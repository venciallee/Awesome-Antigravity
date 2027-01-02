// Per-board file-stem helpers. Each board id has a plain stem (non-safe
// characters replaced with "-") and a hashed stem (plain plus an 8-hex hash of
// the raw id). Existing boards keep the stem their `file` field already
// records so older workspaces stay intact. Path and stem comparisons ignore
// letter case because the default macOS and Windows file systems ignore it.
import { createHash } from 'node:crypto';
                                                              

                                                                 
                   
                     
  

                                  
               
                     
 

                                      
                       
                  
 

// Plain stem with unsafe characters replaced by "-".
export function legacyBoardFileStem(id        )         {
  return id.replace(/[^a-zA-Z0-9_-]/g, '-');
}

// Plain stem plus an 8-hex-character SHA-256 suffix of the raw id.
export function hashedBoardFileStem(id        )         {
  const plain = legacyBoardFileStem(id);
  const hash = createHash('sha256').update(id).digest('hex').slice(0, 8);
  return `${plain}-${hash}`;
}

// Default stem for an id: plain if cleaning leaves it unchanged, hashed otherwise.
export function boardFileStem(id        )         {
  const plain = legacyBoardFileStem(id);
  return plain === id ? plain : hashedBoardFileStem(id);
}

// Both stems [plain, hashed] a board may use on disk.
export function candidateBoardFileStems(id        )                   {
  return [legacyBoardFileStem(id), hashedBoardFileStem(id)];
}

// Stem currently in use by a board, preferring the one recorded in `board.file`.
export function boardStem(board                                 )         {
  const file = board.file;
  if (typeof file === 'string' && file.startsWith('boards/')) {
    const base = file.slice('boards/'.length);
    let extracted                = null;
    if (base.endsWith('.scene.json')) {
      extracted = base.slice(0, -'.scene.json'.length);
    } else if (base.endsWith('.html')) {
      extracted = base.slice(0, -'.html'.length);
    }
    if (extracted !== null) {
      const [plain, hashed] = candidateBoardFileStems(board.id);
      if (extracted === plain || extracted === hashed) {
        return extracted;
      }
    }
  }
  return boardFileStem(board.id);
}

export function recordedBoardPaths(board                 )           {
  const out           = [];
  if (typeof board.file === 'string' && board.file.length > 0) out.push(board.file);
  if (typeof board.cssFile === 'string' && board.cssFile.length > 0) out.push(board.cssFile);
  if (typeof board.logicFile === 'string' && board.logicFile.length > 0) out.push(board.logicFile);
  return out;
}

// Extracts the stem from a `boards/` or `logic/` relative path.
export function stemFromBoardFilePath(relPath        )                {
  if (relPath.startsWith('boards/')) {
    const name = relPath.slice('boards/'.length);
    if (!name || name.includes('/')) return null;
    if (name.endsWith('.scene.json')) return name.slice(0, -'.scene.json'.length);
    const dot = name.lastIndexOf('.');
    return dot > 0 ? name.slice(0, dot) : null;
  }
  if (relPath.startsWith('logic/')) {
    const name = relPath.slice('logic/'.length);
    if (!name || name.includes('/') || !name.endsWith('.js')) return null;
    return name.slice(0, -'.js'.length);
  }
  return null;
}

// Returns another board's id if any of its recorded paths uses `stem` (case-insensitive).
export function findBoardUsingStem(
  manifest                                ,
  stem        ,
  excludeBoardId         ,
)                {
  const needle = stem.toLowerCase();
  for (const board of Object.values(manifest.boards)) {
    if (excludeBoardId !== undefined && board.id === excludeBoardId) continue;
    for (const relPath of recordedBoardPaths(board                   )) {
      const used = stemFromBoardFilePath(relPath);
      if (used && used.toLowerCase() === needle) return board.id;
    }
  }
  return null;
}

// Returns true if another board records `relPath` (case-insensitive).
export function isPathRecordedByOtherBoard(
  manifest                                ,
  relPath        ,
  excludeBoardId        ,
)          {
  const needle = relPath.toLowerCase();
  for (const board of Object.values(manifest.boards)) {
    if (board.id === excludeBoardId) continue;
    for (const recorded of recordedBoardPaths(board                   )) {
      if (recorded.toLowerCase() === needle) return true;
    }
  }
  return false;
}

// Picks a free stem for a new board, preferring plain when clean and unused.
export function chooseNewBoardStem(
  manifest                                ,
  id        ,
)         {
  const plain = legacyBoardFileStem(id);
  if (plain === id && !findBoardUsingStem(manifest, plain, id)) {
    return plain;
  }
  const hashed = hashedBoardFileStem(id);
  const conflict = findBoardUsingStem(manifest, hashed, id);
  if (conflict) {
    throw new Error(`Board "${id}" file stem "${hashed}" collides with existing board "${conflict}"`);
  }
  return hashed;
}

// Lists relative paths recorded by two or more boards (case-insensitive).
export function findSharedBoardFiles(manifest                                )                    {
  const groups = new Map                                                 ();
  for (const board of Object.values(manifest.boards)) {
    for (const relPath of recordedBoardPaths(board                   )) {
      const key = relPath.toLowerCase();
      let group = groups.get(key);
      if (!group) {
        group = { file: relPath, boardIds: new Set        () };
        groups.set(key, group);
      }
      group.boardIds.add(board.id);
    }
  }
  const shared                    = [];
  for (const group of groups.values()) {
    if (group.boardIds.size >= 2) {
      shared.push({ file: group.file, boardIds: [...group.boardIds] });
    }
  }
  return shared;
}
