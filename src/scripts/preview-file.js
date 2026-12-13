// @ts-check
//
// Dry run of the upload pipeline: reads and cleans a CSV/XLSX file and prints a summary of
// accepted and rejected rows and the distinct values per collection. Never touches the database.
// Usage: npm run preview-file -- <path to .csv or .xlsx>

const { readRows } = require('../services/fileReader');
const { mapRow } = require('../services/cleaners');

async function main() {
  const filePath = process.argv[2];
  if (!filePath) {
    console.error('Usage: npm run preview-file -- <path to .csv or .xlsx>');
    process.exitCode = 1;
    return;
  }

  let total = 0;
  let accepted = 0;
  /** @type {Map<string, number>} reason -> how many rows */
  const rejected = new Map();
  /** @type {import('../services/cleaners').ParsedRow[]} */
  const samples = [];

  const distinct = {
    agents: new Set(),
    users: new Set(),
    accounts: new Set(),
    categories: new Set(),
    carriers: new Set(),
    policies: new Set(),
  };

  for await (const raw of readRows(filePath)) {
    total++;
    const result = mapRow(raw);

    if (!result.ok) {
      rejected.set(result.reason, (rejected.get(result.reason) ?? 0) + 1);
      continue;
    }

    accepted++;
    const d = result.data;
    if (d.agent) distinct.agents.add(d.agent.name);
    distinct.users.add(`${d.user.email}|${d.user.firstName}`);
    if (d.account) distinct.accounts.add(`${d.user.firstName}|${d.account.accountName}`);
    distinct.categories.add(d.category.categoryName);
    distinct.carriers.add(d.carrier.companyName);
    distinct.policies.add(d.policy.policyNumber);
    if (samples.length < 2) samples.push(d);
  }

  console.log(`Rows read: ${total}   accepted: ${accepted}   rejected: ${total - accepted}`);
  for (const [reason, count] of rejected) console.log(`  rejected x${count}: ${reason}`);

  console.log('\nDistinct values (what each collection would get):');
  for (const [name, set] of Object.entries(distinct)) console.log(`  ${name.padEnd(11)} ${set.size}`);

  console.log('\nFirst cleaned rows:');
  console.log(JSON.stringify(samples, null, 2));
}

main().catch((err) => {
  console.error('Preview failed:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
