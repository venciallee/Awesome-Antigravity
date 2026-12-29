// Bounded replay through the preview's visible controls. No authored code runs in Node.
export interface RouteCheck {
  reset: string;
  choices: string[][];
  depth: number;
  goal: { ueId: string; text: string };
}

export function validateRoute(route: RouteCheck): number {
  const id = (s: unknown) => typeof s === 'string' && s.trim() && s.length <= 256;
  if (!route || !id(route.reset) || !id(route.goal?.ueId) || !id(route.goal.text) ||
      !Number.isInteger(route.depth) || route.depth < 1 || route.depth > 12 ||
      !Array.isArray(route.choices) || route.choices.length < 1 || route.choices.length > 8 ||
      route.choices.some(seq => !Array.isArray(seq) || !seq.length || seq.length > 5 ||
        !seq.every(id) || seq.includes(route.reset))) {
    throw new Error('Expected route reset, choices of control IDs, depth and visible text goal');
  }
  const count = route.choices.length ** route.depth;
  if (count > 128) throw new Error('Too many route candidates (maximum 128)');
  return count * (1 + route.depth * Math.max(...route.choices.map(c => c.length)));
}

export async function searchControls(route: RouteCheck, press: (id: string) => Promise<boolean>,
  read: (id: string) => Promise<string>) {
  validateRoute(route);
  const won = async () => (await read(route.goal.ueId)).trim() === route.goal.text.trim();
  const count = route.choices.length ** route.depth;
  for (let n = 0; n < count; n++) {
    if (!await press(route.reset)) throw new Error('Route reset disabled');
    if (await won()) throw new Error('Goal already true after reset');
    const path: string[] = [];
    candidate: for (let d = 0; d < route.depth; d++) {
      const index = Math.floor(n / route.choices.length ** d) % route.choices.length;
      for (const id of route.choices[index]!) {
        if (!await press(id)) break candidate;
        path.push(id);
        if (await won()) return { path, attempts: n + 1 };
      }
    }
  }
  return { path: null, attempts: count };
}
