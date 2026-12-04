-- Torvik social: friends, feed, cheers, challenges, accountability buddies, nudges
CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, key_hash TEXT NOT NULL, name TEXT NOT NULL, bio TEXT DEFAULT '', goal TEXT DEFAULT '', code TEXT UNIQUE NOT NULL, created INTEGER NOT NULL, seen INTEGER);
CREATE TABLE IF NOT EXISTS friends (a TEXT NOT NULL, b TEXT NOT NULL, buddy INTEGER DEFAULT 0, created INTEGER NOT NULL, PRIMARY KEY (a, b));
CREATE TABLE IF NOT EXISTS posts (id TEXT PRIMARY KEY, user TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, data TEXT DEFAULT '{}', day TEXT NOT NULL, created INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS posts_user ON posts (user, created);
CREATE TABLE IF NOT EXISTS cheers (post TEXT NOT NULL, user TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY (post, user));
CREATE TABLE IF NOT EXISTS comments (id TEXT PRIMARY KEY, post TEXT NOT NULL, user TEXT NOT NULL, text TEXT NOT NULL, created INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS comments_post ON comments (post, created);
CREATE TABLE IF NOT EXISTS challenges (id TEXT PRIMARY KEY, owner TEXT NOT NULL, name TEXT NOT NULL, metric TEXT NOT NULL, sport TEXT DEFAULT '', target REAL, start TEXT NOT NULL, end TEXT NOT NULL, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS members (challenge TEXT NOT NULL, user TEXT NOT NULL, joined INTEGER NOT NULL, PRIMARY KEY (challenge, user));
CREATE TABLE IF NOT EXISTS inbox (id TEXT PRIMARY KEY, to_user TEXT NOT NULL, from_user TEXT, kind TEXT NOT NULL, text TEXT NOT NULL, ref TEXT, created INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS inbox_to ON inbox (to_user, created);
CREATE TABLE IF NOT EXISTS live (token TEXT PRIMARY KEY, name TEXT, created INTEGER NOT NULL, expires INTEGER NOT NULL, lat REAL, lon REAL, data TEXT, t INTEGER);
