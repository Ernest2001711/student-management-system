-- =====================================================
-- Student Management System - PostgreSQL (pgAdmin 4)
-- Step 1: right-click Databases > Create > Database, name it: sms
-- Step 2: select sms, open Query Tool, paste and run this file.
-- =====================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;   -- password hashing

-- Clean re-run
DROP VIEW  IF EXISTS v_student_marks, v_pending_registrations CASCADE;
DROP TABLE IF EXISTS marks, submissions, assignments, notes, enrollments, courses, users CASCADE;

-- ---------- TABLES ----------

CREATE TABLE users (
    user_id       SERIAL PRIMARY KEY,
    role          VARCHAR(10)  NOT NULL CHECK (role IN ('admin','lecturer','student')),
    full_name     VARCHAR(100) NOT NULL,
    email         VARCHAR(120) NOT NULL UNIQUE,
    password_hash TEXT         NOT NULL,
    status        VARCHAR(10)  NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending','approved','rejected')),
    created_at    TIMESTAMP    NOT NULL DEFAULT NOW()
);

CREATE TABLE courses (
    course_id   SERIAL PRIMARY KEY,
    code        VARCHAR(20)  NOT NULL UNIQUE,
    name        VARCHAR(150) NOT NULL,
    lecturer_id INT REFERENCES users(user_id) ON DELETE SET NULL,
    created_at  TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE enrollments (
    student_id INT NOT NULL REFERENCES users(user_id)     ON DELETE CASCADE,
    course_id  INT NOT NULL REFERENCES courses(course_id) ON DELETE CASCADE,
    PRIMARY KEY (student_id, course_id)
);

CREATE TABLE notes (
    note_id    SERIAL PRIMARY KEY,
    course_id  INT NOT NULL REFERENCES courses(course_id) ON DELETE CASCADE,
    title      VARCHAR(150) NOT NULL,
    body       TEXT NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE assignments (
    assignment_id SERIAL PRIMARY KEY,
    course_id     INT NOT NULL REFERENCES courses(course_id) ON DELETE CASCADE,
    title         VARCHAR(150) NOT NULL,
    instructions  TEXT,
    due_date      DATE NOT NULL,
    total_marks   INT NOT NULL CHECK (total_marks > 0),
    created_at    TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE submissions (
    submission_id SERIAL PRIMARY KEY,
    assignment_id INT NOT NULL REFERENCES assignments(assignment_id) ON DELETE CASCADE,
    student_id    INT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
    answer        TEXT NOT NULL,
    submitted_at  TIMESTAMP NOT NULL DEFAULT NOW(),
    mark          NUMERIC(5,2) CHECK (mark >= 0),
    feedback      TEXT,
    UNIQUE (assignment_id, student_id)
);

CREATE TABLE marks (
    mark_id    SERIAL PRIMARY KEY,
    student_id INT NOT NULL REFERENCES users(user_id)     ON DELETE CASCADE,
    course_id  INT NOT NULL REFERENCES courses(course_id) ON DELETE CASCADE,
    score      NUMERIC(5,2) NOT NULL CHECK (score BETWEEN 0 AND 100),
    entered_by INT REFERENCES users(user_id) ON DELETE SET NULL,
    updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
    UNIQUE (student_id, course_id)
);

CREATE INDEX idx_courses_lecturer ON courses(lecturer_id);
CREATE INDEX idx_assign_course    ON assignments(course_id);
CREATE INDEX idx_sub_student      ON submissions(student_id);

-- ---------- VIEWS ----------

CREATE VIEW v_pending_registrations AS
SELECT user_id, full_name, email, created_at
FROM users WHERE role = 'student' AND status = 'pending';

CREATE VIEW v_student_marks AS
SELECT u.user_id AS student_id, u.full_name, c.code, c.name AS course, m.score,
       CASE WHEN m.score >= 80 THEN 'A'
            WHEN m.score >= 70 THEN 'B'
            WHEN m.score >= 60 THEN 'C'
            WHEN m.score >= 50 THEN 'D'
            ELSE 'F' END AS grade
FROM marks m
JOIN users   u ON u.user_id   = m.student_id
JOIN courses c ON c.course_id = m.course_id;

-- ---------- SEED DATA ----------

-- Admin login: admin@school.rw / admin123
INSERT INTO users (role, full_name, email, password_hash, status)
VALUES ('admin', 'Administrator', 'admin@school.rw', crypt('admin123', gen_salt('bf')), 'approved');

-- =====================================================
-- QUERIES USED BY THE SYSTEM
-- =====================================================

-- LOGIN (returns a row only if email and password are correct)
-- SELECT user_id, role, full_name, status FROM users
-- WHERE email = 'admin@school.rw' AND password_hash = crypt('admin123', password_hash);

-- STUDENT REGISTRATION (status stays 'pending' until admin approves)
-- INSERT INTO users (role, full_name, email, password_hash)
-- VALUES ('student', 'Amina Uwase', 'amina@example.com', crypt('pass1234', gen_salt('bf')));

-- ADMIN: view, approve, reject
-- SELECT * FROM v_pending_registrations;
-- UPDATE users SET status = 'approved' WHERE user_id = 2;
-- UPDATE users SET status = 'rejected' WHERE user_id = 2;

-- ADMIN: add lecturer / add student (approved immediately)
-- INSERT INTO users (role, full_name, email, password_hash, status)
-- VALUES ('lecturer', 'Dr. Habimana', 'habimana@school.rw', crypt('lect1234', gen_salt('bf')), 'approved');
-- INSERT INTO users (role, full_name, email, password_hash, status)
-- VALUES ('student', 'Jean Mugisha', 'jean@example.com', crypt('stud1234', gen_salt('bf')), 'approved');

-- ADMIN: delete user / list users
-- DELETE FROM users WHERE user_id = 5;
-- SELECT user_id, role, full_name, email, status FROM users ORDER BY role, full_name;

-- LECTURER: add course, enroll student
-- INSERT INTO courses (code, name, lecturer_id) VALUES ('NET301', 'Advanced Routing and Switching', 2);
-- INSERT INTO enrollments (student_id, course_id) VALUES (3, 1);

-- LECTURER: add notes
-- INSERT INTO notes (course_id, title, body) VALUES (1, 'OSPF basics', 'Areas, LSAs and cost...');

-- LECTURER: add assignment
-- INSERT INTO assignments (course_id, title, instructions, due_date, total_marks)
-- VALUES (1, 'VLAN lab', 'Configure 3 VLANs and inter-VLAN routing.', '2026-12-15', 20);

-- STUDENT: submit or resubmit assignment
-- INSERT INTO submissions (assignment_id, student_id, answer) VALUES (1, 3, 'My answer...')
-- ON CONFLICT (assignment_id, student_id)
-- DO UPDATE SET answer = EXCLUDED.answer, submitted_at = NOW()
-- WHERE submissions.mark IS NULL;

-- LECTURER: see submissions and mark them
-- SELECT s.submission_id, u.full_name, s.answer, s.mark, s.feedback
-- FROM submissions s JOIN users u ON u.user_id = s.student_id WHERE s.assignment_id = 1;
-- UPDATE submissions SET mark = 17, feedback = 'Good work' WHERE submission_id = 1;

-- LECTURER: enter or update course marks
-- INSERT INTO marks (student_id, course_id, score, entered_by) VALUES (3, 1, 82, 2)
-- ON CONFLICT (student_id, course_id)
-- DO UPDATE SET score = EXCLUDED.score, entered_by = EXCLUDED.entered_by, updated_at = NOW();

-- STUDENT: view my courses, notes, assignments, marks
-- SELECT c.code, c.name FROM enrollments e JOIN courses c USING (course_id) WHERE e.student_id = 3;
-- SELECT n.title, n.body FROM notes n JOIN enrollments e USING (course_id) WHERE e.student_id = 3;
-- SELECT a.title, a.due_date, a.total_marks, s.mark, s.feedback
-- FROM assignments a JOIN enrollments e USING (course_id)
-- LEFT JOIN submissions s ON s.assignment_id = a.assignment_id AND s.student_id = e.student_id
-- WHERE e.student_id = 3;
-- SELECT code, course, score, grade FROM v_student_marks WHERE student_id = 3;

-- ADMIN: dashboard counts
-- SELECT (SELECT COUNT(*) FROM users WHERE role='student' AND status='approved') AS students,
--        (SELECT COUNT(*) FROM users WHERE role='lecturer') AS lecturers,
--        (SELECT COUNT(*) FROM courses) AS courses,
--        (SELECT COUNT(*) FROM users WHERE status='pending') AS pending;
