import os
import sqlite3
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(__file__)), "iaf_app"))
import server


class StudentAuthTests(unittest.TestCase):
    def setUp(self):
        handle, self.db_path = tempfile.mkstemp(suffix=".db")
        os.close(handle)
        self.original_db_path = server.DB_PATH
        server.DB_PATH = self.db_path
        server.app.config.update(TESTING=True, SECRET_KEY="student-auth-tests")
        con = sqlite3.connect(self.db_path)
        try:
            con.executescript("""
                CREATE TABLE students (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );
                CREATE TABLE homeworks (
                    id INTEGER PRIMARY KEY,
                    title TEXT NOT NULL,
                    note TEXT,
                    mode TEXT NOT NULL,
                    question_ids TEXT NOT NULL,
                    show_answers INTEGER NOT NULL,
                    created_at TEXT NOT NULL
                );
                CREATE TABLE completions (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    homework_id INTEGER NOT NULL,
                    student_name TEXT NOT NULL,
                    answers TEXT NOT NULL,
                    score INTEGER,
                    status TEXT NOT NULL,
                    completed_at TEXT,
                    UNIQUE(homework_id, student_name)
                );
                CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
                INSERT INTO homeworks
                    (id, title, note, mode, question_ids, show_answers, created_at)
                    VALUES (1, 'Practice', '', 'sheet', '[]', 0, '2026-01-01T00:00:00Z');
            """)
        finally:
            con.close()
        self.client = server.app.test_client()
        self.assertEqual(self.client.post("/api/teacher/login", json={"passcode": "iaf2026"}).status_code, 200)

    def tearDown(self):
        server.DB_PATH = self.original_db_path
        os.remove(self.db_path)

    def add_student(self, name, password):
        return self.client.post("/api/teacher/students", json={
            "name": name,
            "password": password,
        })

    def test_student_data_requires_login_and_uses_authenticated_identity(self):
        self.assertEqual(self.client.get("/api/student/bootstrap").status_code, 401)
        self.assertEqual(
            self.client.get("/api/student/homeworks/1?student=Alice").status_code, 401)

        self.assertEqual(self.add_student("Alice", "alice-pass-123").status_code, 201)
        self.assertEqual(self.add_student("Bob", "bob-pass-123").status_code, 201)
        con = sqlite3.connect(self.db_path)
        try:
            con.execute(
                "UPDATE completions SET status='done' "
                "WHERE homework_id=1 AND student_name='Alice'")
            con.commit()
        finally:
            con.close()

        self.assertEqual(self.client.post("/api/student/login", json={
            "name": "Alice",
            "password": "wrong-password",
        }).status_code, 401)
        self.assertEqual(self.client.post("/api/student/login", json={
            "name": "Alice",
            "password": "alice-pass-123",
        }).status_code, 200)

        response = self.client.get("/api/student/bootstrap?student=Bob")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json["student"]["name"], "Alice")
        self.assertEqual(response.json["homeworks"][0]["status"], "done")

    def test_teacher_can_reset_student_password(self):
        added = self.add_student("Alice", "alice-pass-123")
        student_id = added.json["student"]["id"]
        self.client.post("/api/student/login", json={
            "name": "Alice",
            "password": "alice-pass-123",
        })
        response = self.client.put(
            "/api/teacher/students/%s/password" % student_id,
            json={"password": "alice-new-pass"},
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.client.get("/api/student/bootstrap").status_code, 401)
        self.assertEqual(self.client.post("/api/student/login", json={
            "name": "Alice",
            "password": "alice-pass-123",
        }).status_code, 401)
        self.assertEqual(self.client.post("/api/student/login", json={
            "name": "Alice",
            "password": "alice-new-pass",
        }).status_code, 200)

    def test_logout_clears_student_session(self):
        self.add_student("Alice", "alice-pass-123")
        self.client.post("/api/student/login", json={
            "name": "Alice",
            "password": "alice-pass-123",
        })
        self.assertEqual(self.client.post("/api/student/logout").status_code, 200)
        self.assertEqual(self.client.get("/api/student/bootstrap").status_code, 401)


if __name__ == "__main__":
    unittest.main()
