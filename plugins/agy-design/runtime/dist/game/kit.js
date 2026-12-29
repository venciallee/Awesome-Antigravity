// Serialized into opted-in HTML controllers. Keep this factory self-contained.
                                      
                                                                

export function createGameKit(record                                                   ) {
  function finite(...xs          ) {
    if (!xs.every(Number.isFinite)) throw new Error('Expected finite coordinates');
  }

  // Relative motion of two discs over one linear substep. Return the first time of impact.
  function sweep(from       , to       , radius        , targets        ) {
    finite(from.x, from.y, to.x, to.y, radius);
    if (radius < 0) throw new Error('Negative radius');
    let first                                                         = null;
    for (const other of targets) {
      const end = other.end ?? other;
      finite(other.x, other.y, end.x, end.y, other.radius);
      if (other.radius < 0 || !other.id) throw new Error('Invalid target disc');
      const px = from.x - other.x, py = from.y - other.y;
      const dx = to.x - from.x - (end.x - other.x);
      const dy = to.y - from.y - (end.y - other.y);
      const a = dx * dx + dy * dy;
      const b = px * dx + py * dy;
      const c = px * px + py * py - (radius + other.radius) ** 2;
      const disc = b * b - a * c;
      if (c > 0 && (!a || b >= 0 || disc < 0)) continue;
      const t = c <= 0 ? 0 : c / (-b + Math.sqrt(disc));
      if (t > 1 || (first && t >= first.t)) continue;
      first = { id: other.id, t, x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t };
    }
    return first;
  }

  // Exhaust all short plans without merging states that look alike but have different resources.
  function solve      (initial   , actions     , depth        , step                            ,
    outcome                                       , limit = 4096) {
    if (!Number.isInteger(depth) || depth < 0 || depth > 64 || !actions.length ||
        !Number.isInteger(limit) || limit < 1 || limit > 50000) throw new Error('Invalid search bounds');
    let visited = 0, limited = false;
    function visit(state   , path     )             {
      if (visited >= limit) { limited = true; return null; }
      visited++;
      const result = outcome(state);
      if (result === 'win') return path;
      if (result === 'lose') return null;
      if (result !== 'play') throw new Error('Expected win, lose or play');
      if (path.length === depth) return null;
      for (const action of actions) {
        const win = visit(step(structuredClone(state), action), [...path, action]);
        if (win || limited) return win;
      }
      return null;
    }
    const path = visit(structuredClone(initial), []);
    record?.('solve', path !== null);
    return { path, visited, status: path ? 'won' : limited ? 'incomplete' : 'no-win-in-bounds' };
  }

  // The caller supplies the same fixed-tick integrator used during play.
  function replay      (initial   , inputs     , tick                           ,
    goal                       ) {
    if (inputs.length > 36000) throw new Error('Too many ticks');
    let state = structuredClone(initial);
    for (let i = 0; i < inputs.length && !goal(state); i++) state = tick(state, inputs[i] );
    const won = goal(state);
    record?.('replay', won);
    return { state, won };
  }

  // Target and head are angles in radians. Travel is available iris-centre travel, not eye size.
  function gaze(target       , head       , travel       ) {
    finite(target.x, target.y, head.x, head.y, travel.x, travel.y);
    if (travel.x < 0 || travel.y < 0) throw new Error('Negative eye travel');
    const wrap = (v        ) => Math.atan2(Math.sin(v), Math.cos(v));
    const dx = wrap(target.x - head.x) / 0.65, dy = wrap(target.y - head.y) / 0.45;
    const scale = Math.max(1, Math.hypot(dx, dy));
    return { x: travel.x * dx / scale, y: travel.y * dy / scale, limited: scale > 1 };
  }
  // Solve in the plane of motion. Keep bone lengths when unreachable and report the residual.
  function limb(root       , target       , upper        , lower        , bend        ) {
    finite(root.x, root.y, target.x, target.y, upper, lower);
    if (upper <= 0 || lower <= 0 || Math.abs(bend) !== 1) throw new Error('Invalid limb');
    const dx = target.x - root.x, dy = target.y - root.y;
    const distance = Math.hypot(dx, dy);
    const ux = distance ? dx / distance : 1, uy = distance ? dy / distance : 0;
    const reach = Math.max(Math.abs(upper - lower), Math.min(upper + lower, distance));
    const along = reach ? (reach + (upper - lower) * (upper + lower) / reach) / 2 : 0;
    const across = bend * Math.sqrt(Math.max(0, upper * upper - along * along));
    const joint = { x: root.x + ux * along - uy * across, y: root.y + uy * along + ux * across };
    const end = { x: root.x + ux * reach, y: root.y + uy * reach };
    return { joint, end, gap: Math.abs(distance - reach) };
  }
  return { sweep, solve, replay, gaze, limb };
}
