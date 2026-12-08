'use strict';
// usage (stop service first!): node server/reset.js <username> <newpassword>
const bcrypt = require('bcryptjs'), C = require('./lib/core');
const [, , name, pw] = process.argv;
const u = C.db.users.find(x => x.username === String(name).toLowerCase());
if (!u || !pw || pw.length < 8) { console.error('usage: node server/reset.js <username> <newpassword (8+ chars)>'); process.exit(1); }
u.hash = bcrypt.hashSync(pw, 11); u.disabled = false; C.save();
setTimeout(() => { console.log('password reset for', u.username); process.exit(0); }, 300);
