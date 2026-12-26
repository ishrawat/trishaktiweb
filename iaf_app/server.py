"""IAF Group Y - Question Bank + Homework app (Flask; SQLite locally, Supabase Postgres when DATABASE_URL is set).

Run:  python app/server.py        (listens on http://127.0.0.1:5000)
Env:  TEACHER_PASSCODE (default 'iaf2026'), APP_PORT (default 5000), APP_DB (default data/app.db)
      IAF_DATABASE_URL (Postgres URL, e.g. Supabase pooler) -> use Postgres instead of SQLite
      APP_BASE (optional sub-path prefix, e.g. /iaf when hosted under a sub-path)
      APP_SECRET_KEY (required on Vercel; use a long, random secret for signed student sessions)
"""
import csv
import hmac
import io
import json
import os
import re
import sqlite3
from datetime import datetime, timezone
from functools import wraps

from flask import Flask, g, jsonify, render_template, request, send_from_directory, session
from werkzeug.security import check_password_hash, generate_password_hash

try:  # only needed when DATABASE_URL is set (Supabase deployment)
    import psycopg2
    import psycopg2.extras
except ImportError:  # pragma: no cover
    psycopg2 = None

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
DATA = os.environ.get("IAF_DATA_DIR") or (
    os.path.join(ROOT, "iaf_data") if os.path.isdir(os.path.join(ROOT, "iaf_data")) else os.path.join(ROOT, "data"))
DB_PATH = os.environ.get("APP_DB", os.path.join(DATA, "app.db"))
DATABASE_URL = os.environ.get("IAF_DATABASE_URL", "").strip()
PG = bool(DATABASE_URL)
BASE = os.environ.get("APP_BASE", "").rstrip("/")
MEDIA_DIR = os.path.join(DATA, "media")
TAXONOMY_PATH = os.path.join(DATA, "taxonomy.json")
TEACHER_PASSCODE = os.environ.get("TEACHER_PASSCODE", "iaf2026")
LETTERS = "ABCD"

app = Flask(__name__, static_folder=os.path.join(HERE, "static"), template_folder=os.path.join(HERE, "templates"))
SECRET_KEY = os.environ.get("APP_SECRET_KEY")
if not SECRET_KEY and os.environ.get("VERCEL"):
    raise RuntimeError("APP_SECRET_KEY must be configured for student login on Vercel")
app.config["SECRET_KEY"] = SECRET_KEY or os.urandom(32)
app.config["SESSION_COOKIE_HTTPONLY"] = True
app.config["SESSION_COOKIE_SAMESITE"] = "Lax"
app.config["SESSION_COOKIE_SECURE"] = bool(os.environ.get("VERCEL"))
app.config["JSON_AS_ASCII"] = False


if BASE:
    class PrefixMiddleware(object):
        """Serve the whole app under APP_BASE (e.g. /iaf) without changing any route."""

        def __init__(self, wsgi_app):
            self.wsgi_app = wsgi_app

        def __call__(self, environ, start_response):
            path = environ.get("PATH_INFO", "")
            if path == BASE or path.startswith(BASE + "/"):
                environ["SCRIPT_NAME"] = environ.get("SCRIPT_NAME", "") + BASE
                environ["PATH_INFO"] = path[len(BASE):] or "/"
            return self.wsgi_app(environ, start_response)

    app.wsgi_app = PrefixMiddleware(app.wsgi_app)


def now():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


class Row(dict):
    """Result row that can be read by column name or by position (like sqlite3.Row)."""

    def __getitem__(self, key):
        if isinstance(key, int):
            return list(self.values())[key]
        return dict.__getitem__(self, key)


class PgCursor(object):
    def __init__(self, cur):
        self._cur = cur

    def fetchone(self):
        row = self._cur.fetchone()
        return Row(row) if row is not None else None

    def fetchall(self):
        return [Row(r) for r in self._cur.fetchall()]

    def __iter__(self):
        return iter(self.fetchall())


def pg_sql(sql):
    """Translate the SQLite-flavoured SQL used in this file to Postgres."""
    s = sql
    ignore = "INSERT OR IGNORE" in s
    if ignore:
        s = s.replace("INSERT OR IGNORE INTO", "INSERT INTO")
    s = re.sub(r"\b(FROM|INTO|UPDATE|JOIN|TABLE)\s+(questions|homeworks|completions|students|meta|student_auth)\b", r"\1 iaf_\2", s)
    s = re.sub(r"\b(TABLE\s+IF\s+NOT\s+EXISTS\s+)(student_auth)\b", r"\1iaf_\2", s)
    s = s.replace("?", "%s")
    s = re.sub(r"\bLIKE\b", "ILIKE", s)
    if ignore:
        s = s.rstrip() + " ON CONFLICT DO NOTHING"
    return s


class PgConn(object):
    def __init__(self, raw):
        self.raw = raw

    def execute(self, sql, params=()):
        cur = self.raw.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
        cur.execute(pg_sql(sql), params or None)
        return PgCursor(cur)

    def executemany(self, sql, seq):
        cur = self.raw.cursor()
        cur.executemany(pg_sql(sql), seq)
        return PgCursor(cur)

    def commit(self):
        self.raw.commit()

    def close(self):
        self.raw.close()


def db():
    if "db" not in g:
        if PG:
            if psycopg2 is None:
                raise RuntimeError("psycopg2 is required when DATABASE_URL is set")
            g.db = PgConn(psycopg2.connect(DATABASE_URL, connect_timeout=15))
        else:
            con = sqlite3.connect(DB_PATH)
            con.row_factory = sqlite3.Row
            con.execute("PRAGMA foreign_keys = ON")
            g.db = con
    return g.db


@app.teardown_appcontext
def close_db(exc=None):
    con = g.pop("db", None)
    if con is not None:
        con.close()


def taxonomy():
    with open(TAXONOMY_PATH, encoding="utf-8") as f:
        return json.load(f)["subjects"]


def err(message, status=400):
    return jsonify({"error": message}), status


USERNAME_KEY_PREFIX = "student_username:"


def valid_student_password(password):
    return isinstance(password, str) and 8 <= len(password) <= 128 and bool(password.strip())


def valid_username(username):
    return bool(re.match(r"^[A-Za-z0-9._-]{3,30}$", username or ""))


def _all_usernames(con):
    """Map student id -> username, stored in the meta table."""
    out = {}
    for r in con.execute("SELECT key, value FROM meta WHERE key LIKE 'student_username:%'").fetchall():
        try:
            out[int(str(r["key"]).split(":", 1)[1])] = r["value"]
        except (ValueError, IndexError):
            pass
    return out


def _save_username(con, sid, username):
    key = USERNAME_KEY_PREFIX + str(sid)
    con.execute("DELETE FROM meta WHERE key=?", (key,))
    if username:
        con.execute("INSERT INTO meta (key, value) VALUES (?, ?)", (key, username))


def ensure_student_auth(con):
    if PG:
        # On Supabase the table is created once from build/supabase_schema.sql;
        # the app role has no CREATE privilege on the public schema.
        return
    con.execute("CREATE TABLE IF NOT EXISTS student_auth ("
                "student_id BIGINT PRIMARY KEY, password_hash TEXT NOT NULL, "
                "auth_version INTEGER NOT NULL DEFAULT 1)")
    con.commit()


def is_teacher():
    return bool(session.get("teacher"))


def teacher_required(fn):
    @wraps(fn)
    def wrapper(*args, **kwargs):
        if not is_teacher():
            return err("Teacher login required", 401)
        return fn(*args, **kwargs)
    return wrapper


def q_row_out(row, with_key=True):
    meta = json.loads(row["meta"] or "{}")
    out = {
        "id": row["id"],
        "source": row["source"],
        "subject": row["subject"],
        "topic": row["topic"],
        "micro_topic": row["micro_topic"],
        "difficulty": row["difficulty"],
        "question_type": row["question_type"],
        "text": row["text"],
        "image_url": row["image_url"],
        "options": json.loads(row["options"]),
        "flagged": row["flagged"],
        "meta": meta,
        "text_hi": meta.get("text_hi") or "",
        "options_hi": meta.get("options_hi") or [],
        "explanation_hi": meta.get("explanation_hi") or "",
    }
    if with_key:
        out["correct_answer"] = row["correct_answer"]
        out["explanation"] = row["explanation"]
    return out


# --------------------------------------------------------------------------- pages

@app.route("/")
@app.route("/student")
@app.route("/h/<int:hid>")
def student_page(hid=None):
    return render_template("student.html", base=BASE)


@app.route("/teacher")
def teacher_page():
    return render_template("teacher.html", base=BASE)


@app.route("/media/<path:filename>")
def media(filename):
    return send_from_directory(MEDIA_DIR, filename)


@app.route("/healthz")
def healthz():
    return jsonify({"ok": True})


# --------------------------------------------------------------------------- teacher auth

@app.post("/api/teacher/login")
def teacher_login():
    body = request.get_json(silent=True) or {}
    code = str(body.get("passcode", "")).strip()
    if not code or not hmac.compare_digest(code, TEACHER_PASSCODE):
        return err("Wrong passcode", 401)
    session["teacher"] = True
    return jsonify({"ok": True})


@app.post("/api/teacher/logout")
def teacher_logout():
    session.pop("teacher", None)
    return jsonify({"ok": True})


@app.get("/api/teacher/me")
def teacher_me():
    return jsonify({"auth": is_teacher()})


# --------------------------------------------------------------------------- teacher: bank

@app.get("/api/teacher/taxonomy")
@teacher_required
def teacher_taxonomy():
    tax = taxonomy()
    rows = db().execute(
        "SELECT subject, topic, COUNT(*) AS n, "
        "SUM(CASE WHEN source='pyq' THEN 1 ELSE 0 END) AS pyq, "
        "SUM(CASE WHEN source='generated' THEN 1 ELSE 0 END) AS gen "
        "FROM questions GROUP BY subject, topic").fetchall()
    stats = {(r["subject"], r["topic"]): r for r in rows}
    out = {}
    for subject, topics in tax.items():
        out[subject] = {}
        for topic in topics:
            r = stats.get((subject, topic))
            out[subject][topic] = {
                "micros": list(topic_micros(tax, subject, topic)),
                "total": r["n"] if r else 0,
                "pyq": r["pyq"] if r else 0,
                "generated": r["gen"] if r else 0,
            }
    return jsonify({"subjects": out})


def topic_micros(tax, subject, topic):
    return tax.get(subject, {}).get(topic, [])


def _question_usage(con):
    """Map question id -> list of homeworks it was already given in."""
    usage = {}
    for hw in con.execute("SELECT id, title, question_ids, created_at FROM homeworks ORDER BY created_at DESC, id DESC").fetchall():
        try:
            qids = json.loads(hw["question_ids"] or "[]")
        except ValueError:
            qids = []
        for qid in qids:
            usage.setdefault(int(qid), []).append(
                {"id": hw["id"], "title": hw["title"], "date": hw["created_at"]})
    return usage


@app.get("/api/teacher/questions")
@teacher_required
def teacher_questions():
    args = request.args
    con = db()
    usage = _question_usage(con)
    used_ids = sorted(usage.keys())
    where, params = [], []
    for field in ("subject", "topic", "micro_topic", "difficulty", "source"):
        v = (args.get(field) or "").strip()
        if v:
            where.append("%s = ?" % field)
            params.append(v)
    if args.get("flagged") in ("1", "0"):
        where.append("flagged = ?")
        params.append(int(args["flagged"]))
    used_filter = (args.get("used") or "").strip()
    if used_filter == "0":
        if used_ids:
            where.append("id NOT IN (%s)" % ",".join("?" * len(used_ids)))
            params += used_ids
    elif used_filter == "1":
        if used_ids:
            where.append("id IN (%s)" % ",".join("?" * len(used_ids)))
            params += used_ids
        else:
            where.append("1 = 0")
    qtext = (args.get("q") or "").strip()
    if qtext:
        where.append("(text LIKE ? OR options LIKE ? OR explanation LIKE ?)")
        params += ["%" + qtext + "%"] * 3
    where_sql = (" WHERE " + " AND ".join(where)) if where else ""
    try:
        page = max(1, int(args.get("page", 1)))
        per_page = min(100, max(1, int(args.get("per_page", 20))))
    except ValueError:
        return err("Bad page parameters")
    total = con.execute("SELECT COUNT(*) FROM questions" + where_sql, params).fetchone()[0]
    order_sql = " ORDER BY RANDOM()" if args.get("order") == "random" else " ORDER BY id"
    rows = con.execute(
        "SELECT * FROM questions" + where_sql + order_sql + " LIMIT ? OFFSET ?",
        params + [per_page, (page - 1) * per_page]).fetchall()
    pages = max(1, (total + per_page - 1) // per_page)
    items = []
    for r in rows:
        item = q_row_out(r)
        item["used_in"] = usage.get(int(r["id"]), [])
        items.append(item)
    bank_total = con.execute("SELECT COUNT(*) FROM questions").fetchone()[0]
    return jsonify({"total": total, "page": page, "pages": pages, "per_page": per_page,
                    "bank_total": bank_total, "unused_total": max(0, bank_total - len(used_ids)),
                    "items": items})


def _clean_question_fields(body, partial=False):
    """Validate incoming question fields; return (fields, error)."""
    fields = {}
    if not partial or "text" in body:
        text = re.sub(r"\s+", " ", str(body.get("text", ""))).strip()
        if len(text) < 8:
            return None, "Question text is too short"
        fields["text"] = text
    if not partial or "options" in body:
        opts = body.get("options")
        if isinstance(opts, str):
            opts = [o.strip() for o in opts.split("|")]
        if not isinstance(opts, list):
            return None, "Options must be a list of 4 values"
        opts = [re.sub(r"\s+", " ", str(o)).strip() for o in opts]
        if len(opts) != 4 or any(not o for o in opts):
            return None, "Exactly 4 non-empty options are required"
        if len({o.lower() for o in opts}) != 4:
            return None, "Options must be distinct"
        fields["options"] = opts
    if not partial or "correct_answer" in body:
        key = str(body.get("correct_answer", "")).strip().upper()
        if key not in ("A", "B", "C", "D"):
            return None, "correct_answer must be A, B, C or D"
        fields["correct_answer"] = key
    if not partial or "explanation" in body:
        fields["explanation"] = re.sub(r"\s+", " ", str(body.get("explanation", ""))).strip()
    if "difficulty" in body:
        if body["difficulty"] not in ("normal", "medium", "tough"):
            return None, "difficulty must be normal, medium or tough"
        fields["difficulty"] = body["difficulty"]
    if "micro_topic" in body:
        fields["micro_topic"] = str(body["micro_topic"]).strip()
    if "flagged" in body:
        fields["flagged"] = 1 if body["flagged"] else 0
    return fields, None


@app.post("/api/teacher/questions")
@teacher_required
def teacher_question_create():
    body = request.get_json(silent=True) or {}
    for k in ("subject", "topic", "micro_topic", "difficulty", "text", "options", "correct_answer"):
        if k not in body:
            return err("Missing field: " + k)
    tax = taxonomy()
    if body["subject"] not in tax or body["topic"] not in tax[body["subject"]]:
        return err("Subject/topic not in the locked taxonomy")
    if body["micro_topic"] not in tax[body["subject"]][body["topic"]]:
        return err("Micro-topic not in the locked taxonomy")
    fields, error = _clean_question_fields(body)
    if error:
        return err(error)
    con = db()
    cur = con.execute(
        "INSERT INTO questions (source, subject, topic, micro_topic, difficulty, question_type, text, image_url, options,"
        " correct_answer, explanation, flagged, meta, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id",
        ("generated", body["subject"], body["topic"], body["micro_topic"], fields["difficulty"],
         str(body.get("question_type") or "MCQ"), fields["text"], body.get("image_url"),
         json.dumps(fields["options"], ensure_ascii=False), fields["correct_answer"], fields["explanation"],
         fields.get("flagged", 0), json.dumps({"manual": True}), now()))
    new_id = cur.fetchone()[0]
    con.commit()
    row = con.execute("SELECT * FROM questions WHERE id=?", (new_id,)).fetchone()
    return jsonify({"item": q_row_out(row)}), 201


@app.patch("/api/teacher/questions/<int:qid>")
@teacher_required
def teacher_question_update(qid):
    con = db()
    row = con.execute("SELECT * FROM questions WHERE id=?", (qid,)).fetchone()
    if not row:
        return err("Question not found", 404)
    body = request.get_json(silent=True) or {}
    fields, error = _clean_question_fields(body, partial=True)
    if error:
        return err(error)
    if "micro_topic" in fields:
        tax = taxonomy()
        if fields["micro_topic"] not in tax.get(row["subject"], {}).get(row["topic"], []):
            return err("Micro-topic not in the locked taxonomy for this topic")
    if fields:
        if "options" in fields:
            fields["options"] = json.dumps(fields["options"], ensure_ascii=False)
        sets = ", ".join("%s = ?" % k for k in fields)
        con.execute("UPDATE questions SET " + sets + " WHERE id=?", list(fields.values()) + [qid])
        con.commit()
    row = con.execute("SELECT * FROM questions WHERE id=?", (qid,)).fetchone()
    return jsonify({"item": q_row_out(row)})


@app.delete("/api/teacher/questions/<int:qid>")
@teacher_required
def teacher_question_delete(qid):
    con = db()
    row = con.execute("SELECT * FROM questions WHERE id=?", (qid,)).fetchone()
    if not row:
        return err("Question not found", 404)
    for hw in con.execute("SELECT id, title, question_ids FROM homeworks").fetchall():
        if qid in json.loads(hw["question_ids"]):
            return err("This question is used in homework '%s'. Remove it from that homework first." % hw["title"], 409)
    con.execute("DELETE FROM questions WHERE id=?", (qid,))
    con.commit()
    return jsonify({"ok": True})


@app.post("/api/teacher/questions/bulk-flag")
@teacher_required
def teacher_bulk_flag():
    body = request.get_json(silent=True) or {}
    ids = body.get("ids") or []
    if not isinstance(ids, list) or not ids:
        return err("ids must be a non-empty list")
    con = db()
    con.executemany("UPDATE questions SET flagged=? WHERE id=?",
                    [(1 if body.get("flagged", True) else 0, int(i)) for i in ids])
    con.commit()
    return jsonify({"ok": True, "updated": len(ids)})


def _row_from_import(item, tax, defaults=None):
    """Normalise one uploaded question. Returns (row_dict, error)."""
    if not isinstance(item, dict):
        return None, "not an object"
    defaults = defaults or {}
    subject = str(item.get("subject", "") or defaults.get("subject", "")).strip()
    topic = str(item.get("topic", "") or defaults.get("topic", "")).strip()
    micro = str(item.get("micro_topic", "") or item.get("micro", "") or defaults.get("micro_topic", "")).strip() or "PYQ Mixed"
    diff = str(item.get("difficulty", "") or defaults.get("difficulty", "") or "normal").strip().lower()
    if subject not in tax:
        return None, "unknown subject %r" % subject
    if topic not in tax[subject]:
        return None, "unknown topic %r for %s" % (topic, subject)
    if micro not in tax[subject][topic]:
        return None, "unknown micro-topic %r for %s / %s" % (micro, subject, topic)
    if diff not in ("normal", "medium", "tough"):
        return None, "difficulty must be normal/medium/tough, got %r" % diff
    opts = item.get("options")
    if opts is None:
        opts = [item.get("option_a"), item.get("option_b"), item.get("option_c"), item.get("option_d")]
    if isinstance(opts, str):
        opts = [o.strip() for o in opts.split("|")]
    if not isinstance(opts, list) or len(opts) != 4:
        return None, "need exactly 4 options"
    opts = [re.sub(r"\s+", " ", str(o)).strip() for o in opts]
    if any(not o for o in opts):
        return None, "empty option"
    if len({o.lower() for o in opts}) != 4:
        return None, "duplicate options"
    key = str(item.get("correct_answer", "")).strip()
    if key.upper() in ("A", "B", "C", "D") and len(key) == 1:
        key = key.upper()
    else:
        matches = [LETTERS[i] for i, o in enumerate(opts) if o.lower() == key.lower()]
        if len(matches) != 1:
            return None, "correct_answer must be A-D or exactly match one option"
        key = matches[0]
    text = re.sub(r"\s+", " ", str(item.get("text", ""))).strip()
    if len(text) < 8:
        return None, "text too short"
    expl = re.sub(r"\s+", " ", str(item.get("explanation", ""))).strip()
    return {
        "subject": subject, "topic": topic, "micro_topic": micro, "difficulty": diff,
        "question_type": str(item.get("question_type") or "MCQ").strip() or "MCQ",
        "text": text, "image_url": (str(item.get("image_url")).strip() or None) if item.get("image_url") else None,
        "options": opts, "correct_answer": key, "explanation": expl,
    }, None


@app.post("/api/teacher/questions/import")
@teacher_required
def teacher_import():
    body = request.get_json(silent=True) or {}
    fmt = str(body.get("format", "json")).lower()
    data = body.get("data", "")
    defaults = body.get("defaults") if isinstance(body.get("defaults"), dict) else {}
    tax = taxonomy()
    added, skipped, errors = 0, 0, []
    items = []
    if fmt == "lines":
        for line in str(data).splitlines():
            line = line.strip()
            if not line:
                continue
            sep = "|" if "|" in line else ("\t" if "\t" in line else None)
            if not sep:
                items.append({})
                continue
            parts = [p.strip() for p in line.split(sep)]
            if len(parts) < 6:
                items.append({})
                continue
            d = {"text": parts[0], "options": parts[1:5], "correct_answer": parts[5]}
            if len(parts) > 6:
                d["explanation"] = parts[6]
            items.append(d)
    elif fmt == "json":
        try:
            parsed = json.loads(data)
        except Exception as exc:
            return err("Invalid JSON: %s" % exc)
        if isinstance(parsed, dict):
            parsed = parsed.get("questions", parsed.get("items", []))
        if not isinstance(parsed, list):
            return err("JSON must be a list of question objects (or {\"questions\": [...]})")
        items = parsed
    elif fmt == "csv":
        try:
            reader = csv.DictReader(io.StringIO(data))
            items = [dict(r) for r in reader]
        except Exception as exc:
            return err("Invalid CSV: %s" % exc)
        if not items:
            return err("CSV has no data rows. First row must be the header.")
    else:
        return err("format must be lines, json or csv")
    con = db()
    new_ids = []
    for i, item in enumerate(items, 1):
        if not item and fmt == "lines":
            skipped += 1
            if len(errors) < 25:
                errors.append({"row": i, "error": "need: question | A | B | C | D | answer (| explanation)"})
            continue
        row, error = _row_from_import(item, tax, defaults)
        if error:
            skipped += 1
            if len(errors) < 25:
                errors.append({"row": i, "error": error})
            continue
        cur = con.execute(
            "INSERT INTO questions (source, subject, topic, micro_topic, difficulty, question_type, text, image_url,"
            " options, correct_answer, explanation, flagged, meta, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id",
            ("generated", row["subject"], row["topic"], row["micro_topic"], row["difficulty"], row["question_type"],
             row["text"], row["image_url"], json.dumps(row["options"], ensure_ascii=False), row["correct_answer"],
             row["explanation"], 0, json.dumps({"imported": True}), now()))
        new_ids.append(cur.fetchone()[0])
        added += 1
    con.commit()
    out_items = []
    if new_ids:
        marks = ",".join("?" * len(new_ids))
        rows = {r["id"]: r for r in con.execute("SELECT * FROM questions WHERE id IN (%s)" % marks, new_ids).fetchall()}
        out_items = [q_row_out(rows[i]) for i in new_ids if i in rows]
    return jsonify({"added": added, "skipped": skipped, "errors": errors, "items": out_items})


# --------------------------------------------------------------------------- teacher: students

@app.get("/api/teacher/students")
@teacher_required
def teacher_students():
    con = db()
    ensure_student_auth(con)
    rows = con.execute(
        "SELECT s.id, s.name, s.created_at, CASE WHEN a.student_id IS NULL THEN 0 ELSE 1 END AS has_password "
        "FROM students s LEFT JOIN student_auth a ON a.student_id = s.id ORDER BY lower(s.name)").fetchall()
    total_hw = con.execute("SELECT COUNT(*) FROM homeworks").fetchone()[0]
    stats = {}
    for c in con.execute("SELECT student_name, status, score, completed_at FROM completions").fetchall():
        st = stats.setdefault(c["student_name"],
                              {"done": 0, "seen": 0, "pending": 0, "scores": [], "last_done": None})
        status = c["status"] or "pending"
        if status == "done":
            st["done"] += 1
            if c["score"] is not None:
                st["scores"].append(c["score"])
            if c["completed_at"] and (st["last_done"] is None or c["completed_at"] > st["last_done"]):
                st["last_done"] = c["completed_at"]
        elif status == "seen":
            st["seen"] += 1
        else:
            st["pending"] += 1
    usernames = _all_usernames(con)
    out = []
    for r in rows:
        st = stats.get(r["name"], {"done": 0, "seen": 0, "pending": total_hw, "scores": [], "last_done": None})
        scores = st["scores"]
        out.append({"id": r["id"], "name": r["name"], "created_at": r["created_at"],
                    "username": usernames.get(r["id"], ""),
                    "has_password": bool(r["has_password"]),
                    "homeworks_total": total_hw, "done": st["done"], "seen": st["seen"], "pending": st["pending"],
                    "avg_score": round(sum(scores) / len(scores), 1) if scores else None,
                    "last_done": st["last_done"]})
    return jsonify({"students": out, "homeworks_total": total_hw})


@app.post("/api/teacher/students")
@teacher_required
def teacher_student_add():
    body = request.get_json(silent=True) or {}
    name = re.sub(r"\s+", " ", str(body.get("name", ""))).strip()
    password = body.get("password")
    if len(name) < 2 or len(name) > 60:
        return err("Name must be 2-60 characters")
    if not valid_student_password(password):
        return err("Password must be 8-128 characters")
    username = str(body.get("username", "") or "").strip()
    if username and not valid_username(username):
        return err("Username must be 3-30 letters, numbers, dot, dash or underscore (no spaces)")
    con = db()
    ensure_student_auth(con)
    exists = con.execute("SELECT 1 FROM students WHERE lower(name) = lower(?)", (name,)).fetchone()
    if exists:
        return err("Student '%s' already exists" % name, 409)
    if username:
        low = username.lower()
        if con.execute("SELECT 1 FROM students WHERE lower(name)=?", (low,)).fetchone():
            return err("This username is a student name. Pick a different username.", 409)
        if any(str(u).lower() == low for u in _all_usernames(con).values()):
            return err("Username is already used by another student", 409)
    cur = con.execute("INSERT INTO students (name, created_at) VALUES (?, ?) RETURNING id", (name, now()))
    new_id = cur.fetchone()[0]
    con.execute("INSERT INTO student_auth (student_id, password_hash) VALUES (?, ?)",
                (new_id, generate_password_hash(password, method="pbkdf2:sha256:600000")))
    if username:
        _save_username(con, new_id, username)
    for hw in con.execute("SELECT id FROM homeworks").fetchall():
        con.execute("INSERT OR IGNORE INTO completions (homework_id, student_name, answers, score, status, completed_at)"
                    " VALUES (?,?,?,?,?,?)", (hw["id"], name, "{}", None, "pending", None))
    con.commit()
    return jsonify({"student": {"id": new_id, "name": name, "username": username}}), 201


@app.put("/api/teacher/students/<int:sid>/username")
@teacher_required
def teacher_student_username(sid):
    con = db()
    student = con.execute("SELECT id FROM students WHERE id=?", (sid,)).fetchone()
    if not student:
        return err("Student not found", 404)
    body = request.get_json(silent=True) or {}
    username = str(body.get("username", "") or "").strip()
    if username:
        if not valid_username(username):
            return err("Username must be 3-30 letters, numbers, dot, dash or underscore (no spaces)")
        low = username.lower()
        if con.execute("SELECT 1 FROM students WHERE lower(name)=?", (low,)).fetchone():
            return err("This username is a student name. Pick a different username.", 409)
        for other_id, uname in _all_usernames(con).items():
            if other_id != sid and str(uname).lower() == low:
                return err("Username is already used by another student", 409)
    _save_username(con, sid, username)
    con.commit()
    return jsonify({"ok": True, "username": username})


@app.delete("/api/teacher/students/<int:sid>")
@teacher_required
def teacher_student_delete(sid):
    con = db()
    row = con.execute("SELECT * FROM students WHERE id=?", (sid,)).fetchone()
    if not row:
        return err("Student not found", 404)
    ensure_student_auth(con)
    con.execute("DELETE FROM completions WHERE student_name = ?", (row["name"],))
    con.execute("DELETE FROM student_auth WHERE student_id=?", (sid,))
    con.execute("DELETE FROM students WHERE id=?", (sid,))
    con.commit()
    return jsonify({"ok": True})


@app.put("/api/teacher/students/<int:sid>/password")
@teacher_required
def teacher_student_password(sid):
    body = request.get_json(silent=True) or {}
    password = body.get("password")
    if not valid_student_password(password):
        return err("Password must be 8-128 characters")
    con = db()
    student = con.execute("SELECT id FROM students WHERE id=?", (sid,)).fetchone()
    if not student:
        return err("Student not found", 404)
    ensure_student_auth(con)
    password_hash = generate_password_hash(password, method="pbkdf2:sha256:600000")
    old = con.execute("SELECT auth_version FROM student_auth WHERE student_id=?", (sid,)).fetchone()
    auth_version = (old["auth_version"] if old else 0) + 1
    con.execute("DELETE FROM student_auth WHERE student_id=?", (sid,))
    con.execute("INSERT INTO student_auth (student_id, password_hash, auth_version) VALUES (?, ?, ?)",
                (sid, password_hash, auth_version))
    con.commit()
    return jsonify({"ok": True})


# --------------------------------------------------------------------------- teacher: homeworks

def homework_stats(con, hw):
    ids = json.loads(hw["question_ids"])
    names = [r["name"] for r in con.execute("SELECT name FROM students").fetchall()]
    comp = {r["student_name"]: r for r in con.execute("SELECT * FROM completions WHERE homework_id=?", (hw["id"],)).fetchall()}
    done = seen = pending = flagged = 0
    scores = []
    for n in names:
        c = comp.get(n)
        st = c["status"] if c else "pending"
        if st == "done":
            done += 1
            if c["score"] is not None:
                scores.append(c["score"])
        elif st == "seen":
            seen += 1
        else:
            pending += 1
    return {"id": hw["id"], "title": hw["title"], "note": hw["note"], "mode": hw["mode"],
            "show_answers": bool(hw["show_answers"]), "created_at": hw["created_at"],
            "question_count": len(ids), "question_ids": ids, "students": len(names),
            "done": done, "seen": seen, "pending": pending,
            "avg_score": round(sum(scores) / len(scores), 1) if scores else None}


@app.get("/api/teacher/homeworks")
@teacher_required
def teacher_homeworks():
    con = db()
    rows = con.execute("SELECT * FROM homeworks ORDER BY created_at DESC, id DESC").fetchall()
    return jsonify({"homeworks": [homework_stats(con, hw) for hw in rows]})


def _homework_body(body, partial=False):
    out = {}
    if not partial or "title" in body:
        title = re.sub(r"\s+", " ", str(body.get("title", ""))).strip()
        if len(title) < 3 or len(title) > 120:
            return None, "Title must be 3-120 characters"
        out["title"] = title
    if not partial or "note" in body:
        out["note"] = str(body.get("note", "") or "").strip()[:500]
    if not partial or "mode" in body:
        mode = str(body.get("mode", "sheet"))
        if mode not in ("sheet", "tap"):
            return None, "mode must be 'sheet' or 'tap'"
        out["mode"] = mode
    if not partial or "show_answers" in body:
        out["show_answers"] = 1 if body.get("show_answers") else 0
    if not partial or "question_ids" in body:
        qids = body.get("question_ids")
        if not isinstance(qids, list) or not qids:
            return None, "Pick at least one question"
        try:
            qids = [int(x) for x in qids]
        except (TypeError, ValueError):
            return None, "question_ids must be integers"
        if len(set(qids)) != len(qids):
            return None, "question_ids has duplicates"
        if len(qids) > 100:
            return None, "A homework can hold at most 100 questions"
        con = db()
        marks = ",".join("?" * len(qids))
        found = {r[0] for r in con.execute("SELECT id FROM questions WHERE id IN (%s)" % marks, qids).fetchall()}
        missing = [q for q in qids if q not in found]
        if missing:
            return None, "Unknown question ids: %s" % missing[:5]
        out["question_ids"] = qids
    return out, None


@app.post("/api/teacher/homeworks")
@teacher_required
def teacher_homework_create():
    body = request.get_json(silent=True) or {}
    fields, error = _homework_body(body)
    if error:
        return err(error)
    con = db()
    cur = con.execute(
        "INSERT INTO homeworks (title, note, mode, question_ids, show_answers, created_at) VALUES (?,?,?,?,?,?) RETURNING id",
        (fields["title"], fields["note"], fields["mode"], json.dumps(fields["question_ids"]),
         fields["show_answers"], now()))
    hid = cur.fetchone()[0]
    for s in con.execute("SELECT name FROM students").fetchall():
        con.execute("INSERT OR IGNORE INTO completions (homework_id, student_name, answers, score, status, completed_at)"
                    " VALUES (?,?,?,?,?,?)", (hid, s["name"], "{}", None, "pending", None))
    con.commit()
    hw = con.execute("SELECT * FROM homeworks WHERE id=?", (hid,)).fetchone()
    return jsonify({"homework": homework_stats(con, hw)}), 201


@app.patch("/api/teacher/homeworks/<int:hid>")
@teacher_required
def teacher_homework_update(hid):
    con = db()
    hw = con.execute("SELECT * FROM homeworks WHERE id=?", (hid,)).fetchone()
    if not hw:
        return err("Homework not found", 404)
    body = request.get_json(silent=True) or {}
    fields, error = _homework_body(body, partial=True)
    if error:
        return err(error)
    old_ids = json.loads(hw["question_ids"])
    if "question_ids" in fields:
        if fields["question_ids"] != old_ids:
            con.execute("UPDATE completions SET answers='{}', score=NULL, status='pending', completed_at=NULL"
                        " WHERE homework_id=?", (hid,))
        fields["question_ids"] = json.dumps(fields["question_ids"])
    if fields:
        sets = ", ".join("%s = ?" % k for k in fields)
        con.execute("UPDATE homeworks SET " + sets + " WHERE id=?", list(fields.values()) + [hid])
        con.commit()
    hw = con.execute("SELECT * FROM homeworks WHERE id=?", (hid,)).fetchone()
    return jsonify({"homework": homework_stats(con, hw)})


@app.delete("/api/teacher/homeworks/<int:hid>")
@teacher_required
def teacher_homework_delete(hid):
    con = db()
    if not con.execute("SELECT 1 FROM homeworks WHERE id=?", (hid,)).fetchone():
        return err("Homework not found", 404)
    con.execute("DELETE FROM completions WHERE homework_id=?", (hid,))
    con.execute("DELETE FROM homeworks WHERE id=?", (hid,))
    con.commit()
    return jsonify({"ok": True})


@app.get("/api/teacher/homeworks/<int:hid>")
@teacher_required
def teacher_homework_detail(hid):
    con = db()
    hw = con.execute("SELECT * FROM homeworks WHERE id=?", (hid,)).fetchone()
    if not hw:
        return err("Homework not found", 404)
    ids = json.loads(hw["question_ids"])
    marks = ",".join("?" * len(ids))
    rows = {r["id"]: r for r in con.execute("SELECT * FROM questions WHERE id IN (%s)" % marks, ids).fetchall()}
    questions = [q_row_out(rows[i]) for i in ids if i in rows]
    comp = {r["student_name"]: r for r in con.execute("SELECT * FROM completions WHERE homework_id=?", (hid,)).fetchall()}
    table = []
    for s in con.execute("SELECT name FROM students ORDER BY lower(name)").fetchall():
        c = comp.get(s["name"])
        table.append({
            "student_name": s["name"],
            "status": c["status"] if c else "pending",
            "score": c["score"] if c else None,
            "completed_at": c["completed_at"] if c else None,
            "answers": json.loads(c["answers"]) if c and c["answers"] else {},
        })
    return jsonify({"homework": homework_stats(con, hw), "questions": questions, "table": table})


# --------------------------------------------------------------------------- student API

def authenticated_student(con):
    student_id = session.get("student_id")
    if student_id is None:
        return None, err("Student login required", 401)
    student = con.execute(
        "SELECT s.id, s.name, a.auth_version FROM students s "
        "JOIN student_auth a ON a.student_id=s.id WHERE s.id=?",
        (student_id,)).fetchone()
    if not student or student["auth_version"] != session.get("auth_version"):
        session.pop("student_id", None)
        session.pop("auth_version", None)
        return None, err("Student account no longer exists", 401)
    return student, None


@app.post("/api/student/login")
def student_login():
    body = request.get_json(silent=True) or {}
    name = re.sub(r"\s+", " ", str(body.get("name", "") or body.get("username", ""))).strip()
    password = body.get("password")
    if not name or not isinstance(password, str):
        return err("Enter your name or username and password", 400)
    con = db()
    ensure_student_auth(con)
    student = con.execute("SELECT id, name FROM students WHERE lower(name)=lower(?)", (name,)).fetchone()
    if not student:
        row = con.execute("SELECT key FROM meta WHERE lower(value)=lower(?) AND substr(key, 1, 17)='student_username:'",
                          (name,)).fetchone()
        if row:
            try:
                sid = int(str(row["key"]).split(":", 1)[1])
            except (ValueError, IndexError):
                sid = None
            if sid is not None:
                student = con.execute("SELECT id, name FROM students WHERE id=?", (sid,)).fetchone()
    auth = con.execute("SELECT password_hash, auth_version FROM student_auth WHERE student_id=?",
                       (student["id"],)).fetchone() if student else None
    if not auth or not check_password_hash(auth["password_hash"], password):
        return err("Student name or password is incorrect", 401)
    session.pop("student_id", None)
    session.pop("auth_version", None)
    session["student_id"] = student["id"]
    session["auth_version"] = auth["auth_version"]
    return jsonify({"student": {"name": student["name"]}})


@app.post("/api/student/logout")
def student_logout():
    session.pop("student_id", None)
    session.pop("auth_version", None)
    return jsonify({"ok": True})


@app.get("/api/student/bootstrap")
def student_bootstrap():
    con = db()
    student, error = authenticated_student(con)
    if error:
        return error
    comp = {r["homework_id"]: r for r in con.execute(
        "SELECT homework_id, status, score, completed_at FROM completions WHERE student_name=?",
        (student["name"],)).fetchall()}
    hws = []
    for hw in con.execute("SELECT * FROM homeworks ORDER BY created_at DESC, id DESC").fetchall():
        c = comp.get(hw["id"])
        hws.append({"id": hw["id"], "title": hw["title"], "note": hw["note"], "mode": hw["mode"],
                    "show_answers": bool(hw["show_answers"]), "created_at": hw["created_at"],
                    "question_count": len(json.loads(hw["question_ids"])),
                    "status": c["status"] if c else "pending",
                    "score": c["score"] if c else None,
                    "completed_at": c["completed_at"] if c else None})
    return jsonify({"student": {"name": student["name"]}, "homeworks": hws})


def _student_homework(con, hid, name):
    hw = con.execute("SELECT * FROM homeworks WHERE id=?", (hid,)).fetchone()
    if not hw:
        return None, err("Homework not found", 404)
    comp = con.execute("SELECT * FROM completions WHERE homework_id=? AND student_name=?", (hid, name)).fetchone()
    if comp is None:
        con.execute("INSERT OR IGNORE INTO completions (homework_id, student_name, answers, score, status, completed_at)"
                    " VALUES (?,?,?,?,?,?)", (hid, name, "{}", None, "pending", None))
        comp = con.execute("SELECT * FROM completions WHERE homework_id=? AND student_name=?", (hid, name)).fetchone()
    if comp["status"] == "pending":
        con.execute("UPDATE completions SET status='seen' WHERE id=?", (comp["id"],))
        con.commit()
        comp = con.execute("SELECT * FROM completions WHERE homework_id=? AND student_name=?", (hid, name)).fetchone()
    return (hw, comp), None


@app.get("/api/student/homeworks/<int:hid>")
def student_homework(hid):
    con = db()
    student, error = authenticated_student(con)
    if error:
        return error
    name = student["name"]
    res, error = _student_homework(con, hid, name)
    if error:
        return error
    hw, comp = res
    ids = json.loads(hw["question_ids"])
    marks = ",".join("?" * len(ids))
    rows = {r["id"]: r for r in con.execute("SELECT * FROM questions WHERE id IN (%s)" % marks, ids).fetchall()}
    done = comp["status"] == "done"
    reveal = bool(hw["show_answers"]) or (hw["mode"] == "tap" and done)
    questions = []
    for qid in ids:
        r = rows.get(qid)
        if not r:
            continue
        qm = json.loads(r["meta"] or "{}")
        item = {"id": r["id"], "text": r["text"], "image_url": r["image_url"],
                "options": json.loads(r["options"]), "difficulty": r["difficulty"],
                "text_hi": qm.get("text_hi") or "", "options_hi": qm.get("options_hi") or []}
        if reveal:
            item["correct_answer"] = r["correct_answer"]
            item["explanation"] = r["explanation"]
            item["explanation_hi"] = qm.get("explanation_hi") or ""
        questions.append(item)
    return jsonify({
        "homework": {"id": hw["id"], "title": hw["title"], "note": hw["note"], "mode": hw["mode"],
                     "show_answers": bool(hw["show_answers"]), "created_at": hw["created_at"],
                     "question_count": len(questions), "reveal_key": reveal},
        "questions": questions,
        "completion": {"status": comp["status"], "score": comp["score"], "completed_at": comp["completed_at"],
                       "answers": json.loads(comp["answers"] or "{}") if done else {}},
    })


@app.post("/api/student/homeworks/<int:hid>/done")
def student_mark_done(hid):
    con = db()
    student, error = authenticated_student(con)
    if error:
        return error
    name = student["name"]
    res, error = _student_homework(con, hid, name)
    if error:
        return error
    hw, comp = res
    if comp["status"] != "done":
        ts = now()
        con.execute("UPDATE completions SET status='done', completed_at=? WHERE id=?", (ts, comp["id"]))
        con.commit()
        comp = con.execute("SELECT * FROM completions WHERE id=?", (comp["id"],)).fetchone()
    return jsonify({"completion": {"status": comp["status"], "score": comp["score"],
                                   "completed_at": comp["completed_at"]}})


@app.post("/api/student/homeworks/<int:hid>/submit")
def student_submit(hid):
    body = request.get_json(silent=True) or {}
    answers = body.get("answers")
    if not isinstance(answers, dict):
        return err("answers must be an object {question_id: option_letter}")
    con = db()
    student, error = authenticated_student(con)
    if error:
        return error
    name = student["name"]
    hw = con.execute("SELECT * FROM homeworks WHERE id=?", (hid,)).fetchone()
    if not hw:
        return err("Homework not found", 404)
    ids = json.loads(hw["question_ids"])
    marks = ",".join("?" * len(ids))
    rows = {r["id"]: r for r in con.execute("SELECT * FROM questions WHERE id IN (%s)" % marks, ids).fetchall()}
    stored, results, score = {}, [], 0
    for qid in ids:
        r = rows.get(qid)
        if not r:
            continue
        given = str(answers.get(str(qid), "") or "").strip().upper()
        if given not in ("A", "B", "C", "D"):
            given = ""
        ok = given == r["correct_answer"]
        if ok:
            score += 1
        stored[str(qid)] = given
        results.append({"id": qid, "given": given, "correct_answer": r["correct_answer"],
                        "is_correct": ok, "explanation": r["explanation"]})
    ts = now()
    con.execute("INSERT INTO completions (homework_id, student_name, answers, score, status, completed_at)"
                " VALUES (?,?,?,?,?,?) ON CONFLICT(homework_id, student_name) DO UPDATE SET"
                " answers=excluded.answers, score=excluded.score, status='done', completed_at=excluded.completed_at",
                (hid, name, json.dumps(stored), score, "done", ts))
    con.commit()
    return jsonify({"score": score, "total": len(results), "completed_at": ts, "results": results,
                    "homework": {"id": hw["id"], "title": hw["title"], "mode": hw["mode"],
                                 "show_answers": bool(hw["show_answers"])}})


if __name__ == "__main__":
    port = int(os.environ.get("APP_PORT", "5000"))
    if not os.path.exists(DB_PATH):
        raise SystemExit("Database not found at %s. Run: python build/build_db.py" % DB_PATH)
    app.run(host="127.0.0.1", port=port, debug=False, threaded=True)
