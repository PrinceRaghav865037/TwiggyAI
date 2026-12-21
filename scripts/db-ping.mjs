// Connectivity check. Prints only host/port and server version: never credentials.
import pg from "pg";
try { process.loadEnvFile(new URL("../.env", import.meta.url)); } catch {}
for (const name of ["DATABASE_URL", "DIRECT_URL"]) {
  const url = process.env[name];
  if (!url) { console.log(`${name}: not set`); continue; }
  const u = new URL(url);
  const c = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 15000 });
  try {
    await c.connect();
    const r = await c.query("select current_database() db, split_part(version(),' ',2) v");
    console.log(`${name}: OK  host=${u.hostname}:${u.port} db=${r.rows[0].db} postgres=${r.rows[0].v}`);
  } catch (e) { console.log(`${name}: FAILED host=${u.hostname}:${u.port} -> ${e.code ?? ""} ${String(e.message).replace(/:[^@\s]*@/g, ":****@")}`); }
  finally { await c.end().catch(() => {}); }
}
