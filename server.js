require("dotenv").config();
const express = require("express");
const { Pool } = require("pg");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");

const pool = new Pool({
  host: process.env.DB_HOST, port: process.env.DB_PORT,
  database: process.env.DB_NAME, user: process.env.DB_USER, password: process.env.DB_PASSWORD,
});
const q = (sql, p) => pool.query(sql, p).then(r => r.rows);
const app = express();
app.use(express.json({ limit: "15mb" }));
app.use(express.static("public"));           // serves public/index.html
const fs = require("fs"), path = require("path"), crypto = require("crypto");
fs.mkdirSync("uploads", { recursive: true });
app.use("/files", express.static("uploads"));  // uploaded PDFs

// saves a base64 PDF to the uploads folder, returns the stored file name (or null)
const savePdf = data => {
  if (!data) return null;
  const buf = Buffer.from(String(data).split(",").pop(), "base64");
  if (buf.length > 10 * 1024 * 1024) throw Object.assign(new Error("PDF is too big (max 10 MB)"), { status: 400 });
  if (buf.subarray(0, 4).toString() !== "%PDF") throw Object.assign(new Error("Only PDF files are allowed"), { status: 400 });
  const f = crypto.randomUUID() + ".pdf";
  fs.writeFileSync(path.join("uploads", f), buf);
  return f;
};

// ---------- helpers ----------
const wrap = fn => (req, res) => fn(req, res).catch(e => {
  if (!e.status) console.error(e);
  res.status(e.status || (e.code === "23505" ? 409 : 500)).json({ error: e.status ? e.message : e.code === "23505" ? "Already exists" : "Server error" });
});
const auth = (...roles) => (req, res, next) => {
  try {
    const t = (req.headers.authorization || "").replace("Bearer ", "");
    req.user = jwt.verify(t, process.env.JWT_SECRET);
    if (roles.length && !roles.includes(req.user.role)) return res.status(403).json({ error: "Not allowed" });
    next();
  } catch { res.status(401).json({ error: "Please sign in" }); }
};
const hash = pw => bcrypt.hashSync(pw, 10);

// ---------- public ----------
app.get("/api/public/courses", wrap(async (_, res) => res.json(await q("SELECT course_id, code, name FROM courses ORDER BY code"))));

app.post("/api/register", wrap(async (req, res) => {
  const { name, email, pw, course_id } = req.body;
  if (!name || !email || !pw || pw.length < 4) return res.status(400).json({ error: "Fill all fields" });
  const [u] = await q("INSERT INTO users (role, full_name, email, password_hash) VALUES ('student',$1,$2,$3) RETURNING user_id",
    [name.trim(), email.trim().toLowerCase(), hash(pw)]);
  if (course_id) await q("INSERT INTO enrollments VALUES ($1,$2)", [u.user_id, course_id]);
  res.json({ ok: true });
}));

app.post("/api/login", wrap(async (req, res) => {
  const [u] = await q("SELECT * FROM users WHERE email=$1", [(req.body.email || "").trim().toLowerCase()]);
  if (!u || !bcrypt.compareSync(req.body.pw || "", u.password_hash)) return res.status(401).json({ error: "Email or password is wrong" });
  if (u.status === "pending") return res.status(403).json({ error: "Your account is waiting for admin approval" });
  if (u.status === "rejected") return res.status(403).json({ error: "Your registration was rejected" });
  const token = jwt.sign({ id: u.user_id, role: u.role, name: u.full_name }, process.env.JWT_SECRET, { expiresIn: "8h" });
  res.json({ token, user: { id: u.user_id, role: u.role, name: u.full_name } });
}));

// ---------- admin ----------
app.get("/api/users", auth("admin"), wrap(async (req, res) =>
  res.json(await q("SELECT user_id, role, full_name, email, status FROM users WHERE ($1::text IS NULL OR role=$1) ORDER BY full_name", [req.query.role || null]))));
app.post("/api/users", auth("admin"), wrap(async (req, res) => {
  const { role, name, email, pw, course_id } = req.body;
  if (!["student", "lecturer"].includes(role)) return res.status(400).json({ error: "Bad role" });
  const [u] = await q("INSERT INTO users (role, full_name, email, password_hash, status) VALUES ($1,$2,$3,$4,'approved') RETURNING user_id",
    [role, name.trim(), email.trim().toLowerCase(), hash(pw)]);
  if (role === "student" && course_id) await q("INSERT INTO enrollments VALUES ($1,$2)", [u.user_id, course_id]);
  res.json({ ok: true });
}));
app.patch("/api/users/:id/status", auth("admin"), wrap(async (req, res) => {
  await q("UPDATE users SET status=$1 WHERE user_id=$2", [req.body.status, req.params.id]); res.json({ ok: true });
}));
app.delete("/api/users/:id", auth("admin"), wrap(async (req, res) => {
  await q("DELETE FROM users WHERE user_id=$1 AND role<>'admin'", [req.params.id]); res.json({ ok: true });
}));
app.get("/api/admin/courses", auth("admin"), wrap(async (_, res) => res.json(await q(
  `SELECT c.*, u.full_name AS lecturer, (SELECT COUNT(*) FROM enrollments e WHERE e.course_id=c.course_id)::int AS students
   FROM courses c LEFT JOIN users u ON u.user_id=c.lecturer_id ORDER BY c.code`))));
app.delete("/api/courses/:id", auth("admin"), wrap(async (req, res) => {
  await q("DELETE FROM courses WHERE course_id=$1", [req.params.id]); res.json({ ok: true });
}));

// ---------- lecturer ----------
const own = (cid, uid) => q("SELECT 1 FROM courses WHERE course_id=$1 AND lecturer_id=$2", [cid, uid]).then(r => r.length > 0);

app.get("/api/lecturer/courses", auth("lecturer"), wrap(async (req, res) => res.json(await q(
  `SELECT c.*, COALESCE((SELECT json_agg(n ORDER BY n.note_id) FROM notes n WHERE n.course_id=c.course_id), '[]') AS notes
   FROM courses c WHERE lecturer_id=$1 ORDER BY code`, [req.user.id]))));
app.post("/api/courses", auth("lecturer"), wrap(async (req, res) => {
  await q("INSERT INTO courses (code, name, lecturer_id) VALUES ($1,$2,$3)", [req.body.code.trim(), req.body.name.trim(), req.user.id]); res.json({ ok: true });
}));
app.post("/api/notes", auth("lecturer"), wrap(async (req, res) => {
  if (!await own(req.body.course_id, req.user.id)) return res.status(403).json({ error: "Not your course" });
  const f = savePdf(req.body.file_data);
  await q("INSERT INTO notes (course_id, title, body, file_path, file_name) VALUES ($1,$2,$3,$4,$5)",
    [req.body.course_id, req.body.title, req.body.body || "", f, f ? (req.body.file_name || "notes.pdf") : null]); res.json({ ok: true });
}));
app.delete("/api/notes/:id", auth("lecturer"), wrap(async (req, res) => {
  await q("DELETE FROM notes WHERE note_id=$1 AND course_id IN (SELECT course_id FROM courses WHERE lecturer_id=$2)", [req.params.id, req.user.id]); res.json({ ok: true });
}));
app.get("/api/lecturer/assignments", auth("lecturer"), wrap(async (req, res) => res.json(await q(
  `SELECT a.*, c.code, (SELECT COUNT(*) FROM submissions s WHERE s.assignment_id=a.assignment_id)::int AS submitted
   FROM assignments a JOIN courses c USING (course_id) WHERE c.lecturer_id=$1 ORDER BY a.due_date`, [req.user.id]))));
app.post("/api/assignments", auth("lecturer"), wrap(async (req, res) => {
  const b = req.body;
  if (!await own(b.course_id, req.user.id)) return res.status(403).json({ error: "Not your course" });
  await q("INSERT INTO assignments (course_id, title, instructions, due_date, total_marks) VALUES ($1,$2,$3,$4,$5)",
    [b.course_id, b.title, b.instructions || "", b.due_date, b.total_marks]); res.json({ ok: true });
}));
app.get("/api/assignments/:id/submissions", auth("lecturer"), wrap(async (req, res) => res.json(await q(
  `SELECT s.submission_id, u.full_name, s.answer, s.file_path, s.file_name, s.mark, s.feedback FROM submissions s
   JOIN users u ON u.user_id=s.student_id JOIN assignments a USING (assignment_id) JOIN courses c USING (course_id)
   WHERE s.assignment_id=$1 AND c.lecturer_id=$2`, [req.params.id, req.user.id]))));
app.patch("/api/submissions/:id", auth("lecturer"), wrap(async (req, res) => {
  await q(`UPDATE submissions SET mark=$1, feedback=$2 WHERE submission_id=$3 AND assignment_id IN
    (SELECT a.assignment_id FROM assignments a JOIN courses c USING (course_id) WHERE c.lecturer_id=$4)`,
    [req.body.mark, req.body.feedback || "", req.params.id, req.user.id]); res.json({ ok: true });
}));
app.get("/api/courses/:id/students", auth("lecturer"), wrap(async (req, res) => res.json(await q(
  `SELECT u.user_id, u.full_name, m.score FROM enrollments e JOIN users u ON u.user_id=e.student_id
   LEFT JOIN marks m ON m.student_id=u.user_id AND m.course_id=e.course_id
   WHERE e.course_id=$1 AND u.status='approved'
   AND EXISTS (SELECT 1 FROM courses WHERE course_id=$1 AND lecturer_id=$2) ORDER BY u.full_name`, [req.params.id, req.user.id]))));
app.put("/api/marks", auth("lecturer"), wrap(async (req, res) => {
  const { student_id, course_id, score } = req.body;
  if (!await own(course_id, req.user.id)) return res.status(403).json({ error: "Not your course" });
  await q(`INSERT INTO marks (student_id, course_id, score, entered_by) VALUES ($1,$2,$3,$4)
    ON CONFLICT (student_id, course_id) DO UPDATE SET score=EXCLUDED.score, entered_by=EXCLUDED.entered_by, updated_at=NOW()`,
    [student_id, course_id, score, req.user.id]); res.json({ ok: true });
}));

// ---------- student ----------
app.get("/api/student/courses", auth("student"), wrap(async (req, res) => res.json(await q(
  `SELECT c.course_id, c.code, c.name, u.full_name AS lecturer,
   COALESCE((SELECT json_agg(n) FROM notes n WHERE n.course_id=c.course_id), '[]') AS notes
   FROM enrollments e JOIN courses c USING (course_id) LEFT JOIN users u ON u.user_id=c.lecturer_id WHERE e.student_id=$1`, [req.user.id]))));
app.get("/api/student/assignments", auth("student"), wrap(async (req, res) => res.json(await q(
  `SELECT a.assignment_id, a.title, a.instructions, a.due_date, a.total_marks, c.code, s.answer, s.mark, s.feedback, (s.submission_id IS NOT NULL) AS submitted
   FROM enrollments e JOIN assignments a USING (course_id) JOIN courses c USING (course_id)
   LEFT JOIN submissions s ON s.assignment_id=a.assignment_id AND s.student_id=e.student_id
   WHERE e.student_id=$1 ORDER BY a.due_date`, [req.user.id]))));
app.post("/api/submissions", auth("student"), wrap(async (req, res) => {
  const ok = await q(`SELECT 1 FROM assignments a JOIN enrollments e USING (course_id) WHERE a.assignment_id=$1 AND e.student_id=$2`, [req.body.assignment_id, req.user.id]);
  if (!ok.length) return res.status(403).json({ error: "Not your assignment" });
  const f = savePdf(req.body.file_data);
  await q(`INSERT INTO submissions (assignment_id, student_id, answer, file_path, file_name) VALUES ($1,$2,$3,$4,$5)
    ON CONFLICT (assignment_id, student_id) DO UPDATE SET answer=EXCLUDED.answer, file_path=EXCLUDED.file_path, file_name=EXCLUDED.file_name, submitted_at=NOW() WHERE submissions.mark IS NULL`,
    [req.body.assignment_id, req.user.id, req.body.answer || "", f, f ? (req.body.file_name || "answer.pdf") : null]); res.json({ ok: true });
}));
app.get("/api/student/marks", auth("student"), wrap(async (req, res) =>
  res.json(await q("SELECT code, course, score, grade FROM v_student_marks WHERE student_id=$1", [req.user.id]))));

app.listen(process.env.PORT || 3000, () => console.log("Running on http://localhost:" + (process.env.PORT || 3000)));
