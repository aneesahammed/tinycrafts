-- Source of public/sample.sqlite, the "Try sample database" file. Invented data only.
-- Regenerate: rm -f public/sample.sqlite && sqlite3 public/sample.sqlite < scripts/sample-db.sql
-- E2E tests expect users.id 1 to be ada@example.test and her note 'first note'.
CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);
CREATE TABLE notes (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  body TEXT,
  payload BLOB
);

INSERT INTO users (id, email, created_at) VALUES
  (1, 'ada@example.test', '1843-12-10'),
  (2, 'grace@example.test', '1952-05-04'),
  (3, 'alan@example.test', '1936-11-12'),
  (4, 'edsger@example.test', '1959-06-01'),
  (5, 'barbara@example.test', '1974-04-02'),
  (6, 'donald@example.test', '1968-07-15'),
  (7, 'margaret@example.test', '1969-07-20'),
  (8, 'ken@example.test', '1971-11-03'),
  (9, 'frances@example.test', '1962-02-27'),
  (10, 'radia@example.test', '1985-09-09'),
  (11, 'john@example.test', '1958-10-30'),
  (12, 'katherine@example.test', '1961-05-05');

INSERT INTO notes (id, user_id, body, payload) VALUES
  (1, 1, 'first note', X'CAFE'),
  (2, 1, 'Bernoulli numbers, worked step by step', X'B0B0'),
  (3, 1, 'The engine might compose elaborate pieces of music', NULL),
  (4, 2, 'Found the bug: a moth in relay 70', X'0BAD'),
  (5, 2, 'Compiler draft for business data processing', X'C0DE'),
  (6, 3, 'Can machines think? Start with the imitation game', NULL),
  (7, 3, NULL, X'00FF00FF'),
  (8, 4, 'Shortest path: keep a set of settled nodes', X'5EED'),
  (9, 4, 'Go to statement considered harmful', NULL),
  (10, 5, 'Abstract data types hide their representation', X'ADD7'),
  (11, 6, 'Premature optimization is the root of all evil', NULL),
  (12, 6, 'Volume 4 outline, combinatorial algorithms', X'D0D0CAFE'),
  (13, 7, 'Priority display recovered the landing', X'1202'),
  (14, 7, NULL, NULL),
  (15, 8, 'Pipes connect small programs', X'7C7C'),
  (16, 9, 'Optimizing compilers need good data flow analysis', X'F10F'),
  (17, 10, 'Spanning tree keeps the bridges loop free', X'B71D6E'),
  (18, 10, 'An algorithm should be as simple as a tree', NULL),
  (19, 11, 'Recursive functions of symbolic expressions', X'1157'),
  (20, 11, NULL, X'28282929'),
  (21, 12, 'Trajectory checked by hand', X'0C0C'),
  (22, 12, 'Orbital mechanics notes, second pass', NULL),
  (23, 2, 'Nanosecond: a wire 11.8 inches long', X'0E11'),
  (24, 5, 'Liskov substitution, a short example', X'5B57');
