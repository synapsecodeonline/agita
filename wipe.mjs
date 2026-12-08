import { createClient } from '@libsql/client';
const c = createClient({
  url: 'https://agita-synapsecodeonline.aws-sa-east-1.turso.io',
  authToken: 'eyJhbGciOiJFZERTQSIsInR5cCI6IkpXVCJ9.eyJhIjoicnciLCJpYXQiOjE3OTY2NDgwNzQsImlkIjoiMDFhMjRlYzMtZGYwMS03MjBlLThkMTItNmZkOGVhNWNmZjNjIiwia2lkIjoiMDF6YjlfOWV2UU0zRXBscDBBdjItTE1jNXhVeTRXbUkzcGhkOG5EdDk2cyIsInJpZCI6Ijk2YTJiOTVlLTAxZTYtNDc1YS1iMTZmLTBiNDllNzIxYjg3NSJ9.VB2ix_1-puxJOHSUXK4lltXvMAhaaF6cv1_sRlK7z-Tl_7QUjXNaIYAJcGaWtR9YoxnGZPzaJ4L728VjIiJODQ',
});
const tables = ['messages','checkins','rides','ride_calls','party_cmods','confirm_requests','confirmations','snapshots','party_access','parties'];
for (const t of tables) {
  const r = await c.execute(`SELECT COUNT(*) n FROM ${t}`);
  console.log('ANTES', t, r.rows[0].n);
}
const u0 = await c.execute('SELECT COUNT(*) total, SUM(is_premium) prem FROM users');
console.log('ANTES users', JSON.stringify(u0.rows[0]));
for (const t of tables) {
  const r = await c.execute(`DELETE FROM ${t}`);
  console.log('DEPOIS', t, r.rowsAffected, 'apagados');
}
const u = await c.execute('UPDATE users SET is_premium=0, stripe_customer_id=NULL, stripe_subscription_id=NULL');
console.log('users premium/stripe reset →', u.rowsAffected);
const chk = await c.execute("SELECT COUNT(*) n FROM parties");
console.log('parties restantes:', chk.rows[0].n);
console.log('✅ RESET COMPLETO');
