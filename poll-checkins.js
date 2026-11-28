const db = require('/app/server/node_modules/better-sqlite3')('/app/server/data/agita.db');
const c = db.prepare(`SELECT c.party_id, c.user_id, u.display_name, p.name, p.lat, p.lng
  FROM checkins c JOIN parties p ON p.id=c.party_id JOIN users u ON u.id=c.user_id`).all();
console.log(JSON.stringify(c));
