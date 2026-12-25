'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync, backup } = require('node:sqlite');

async function main() {
  const destination = process.argv[2];
  if (!destination) throw new Error('用法：node backup.js <新备份路径>');
  const source = path.join(process.env.DATA_DIR || path.join(__dirname, 'data'), 'park.sqlite');
  const db = new DatabaseSync(source, { readOnly: true, timeout: 5000 });
  try {
    fs.closeSync(fs.openSync(destination, 'wx', 0o600));
    try {
      await backup(db, destination);
    } catch (error) {
      fs.rmSync(destination, { force: true });
      throw error;
    }
  } finally {
    db.close();
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
