// Two separately shuffled passes. Give reviewers the forms, keep the key separate.
export function calibrationForms(pairs, random = Math.random) {
  const key = {};
  const shuffle = values => {
    for (let i = values.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [values[i], values[j]] = [values[j], values[i]];
    }
    return values;
  };
  const order = Object.keys(pairs);
  const firstA = new Set(shuffle([...order]).slice(0, Math.floor(order.length / 2)));
  const forms = [0, 1].map(round =>
    shuffle([...order]).map((name, i) => {
      const { positive, negative } = pairs[name];
      const id = (round ? 'Y' : 'X') + (i + 1);
      const a = firstA.has(name) !== Boolean(round);
      key[id] = { name, expected: a ? 'A' : 'B' };
      return { id, A: a ? positive : negative, B: a ? negative : positive, choice: null };
    }));
  return { forms, key };
}

export function calibrationReport(pairs, { forms, key }) {
  if (!Array.isArray(forms) || forms.length !== 2 || !key) throw new Error('Missing forms or key');
  let answered = 0, correct = 0, complete = 0, consistent = 0;
  const seen = new Set();
  const votes = new Map();
  for (const form of forms) {
    const names = new Set();
    for (const row of form) {
      const { name, expected } = key[row.id] ?? {};
      const pair = pairs[name];
      if (!Object.hasOwn(pairs, name) || seen.has(row.id) || names.has(name) ||
          !['A', 'B'].includes(expected) || !['A', 'B', 'tie', null].includes(row.choice) ||
          row[expected] !== pair.positive || row[expected === 'A' ? 'B' : 'A'] !== pair.negative) {
        throw new Error('Invalid calibration item ' + row.id);
      }
      names.add(name);
      seen.add(row.id);
      if (row.choice !== null) {
        answered++;
        if (row.choice === expected) correct++;
      }
      if (votes.has(name)) {
        const other = votes.get(name);
        if (expected === other.expected) throw new Error('Expected swapped sides for ' + name);
        if (other.choice !== null && row.choice !== null) {
          complete++;
          if (other.choice !== 'tie' && row.choice !== 'tie' && row.choice !== other.choice) consistent++;
        }
      }
      votes.set(name, { expected, choice: row.choice });
    }
    if (names.size !== Object.keys(pairs).length) throw new Error('Incomplete calibration form');
  }
  return { total: seen.size, answered, correct, complete, consistent };
}
