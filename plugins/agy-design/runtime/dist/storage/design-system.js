import { isDeepStrictEqual } from 'node:util';
import { existsSync, readFileSync } from 'node:fs';
import {
  atomicWriteFile,
  atomicWriteJson,
  compileTokensToCss,
  defaultTokensJson,
  resolveDesignPath,
  withBoardLock,
} from './topology.js';

                                      
                  
                 
              
                
 
                   
                
                   
                     
 

function merge(base        , patch        )         {
  const result = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (['__proto__', 'prototype', 'constructor'].includes(key)) continue;
    const old = result[key];
    result[key] =
      value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      old &&
      typeof old === 'object' &&
      !Array.isArray(old)
        ? merge(old          , value          )
        : value;
  }
  return result;
}

export function readSystem(root        )          {
  const path = resolveDesignPath(root, 'system-sources.json');
  if (existsSync(path)) return JSON.parse(readFileSync(path, 'utf8'));
  const read = (file        ) => {
    const p = resolveDesignPath(root, file);
    return existsSync(p) ? readFileSync(p, 'utf8') : '';
  };
  const tokens = read('tokens.json');
  if (!tokens) return {};
  const legacy = { tokens: JSON.parse(tokens), css: read('tokens.css'), guide: read('DESIGN.md') };
  const previous=read('ue-spec.json') ? { project: legacy } : read('sync-state.json') ? { code: legacy } : {};
  // A token set can predate the first project or code index. Only carry the
  // dedicated role group forward, never the rest of a starter palette.
  const inherited=legacy.tokens.inherited;
  return inherited && typeof inherited==='object' && !Array.isArray(inherited)
    ? {...previous,overrides:{inherited}}:previous;
}

// A freshly initialized palette is not evidence of a project's brand.
export function tokenOrigin(root       , system          ) {
  const file=resolveDesignPath(root,'tokens.json');
  if(!existsSync(file))return 'missing';
  let values        ;
  try {values=JSON.parse(readFileSync(file,'utf8'));}catch{return 'invalid'}
  if(isDeepStrictEqual(values,defaultTokensJson()))return 'starter-values';
  const sources=system??readSystem(root);
  if (sources.project || sources.code) return 'indexed';
  return sources.overrides?.inherited?'declared-roles':'local-unattributed';
}

function variables(css = '') {
  const entries = new Map                ();
  for (const block of css.matchAll(/([^{}]*)\{([^{}]+)\}/g)) {
    const mode = block[1] .includes('dark') ? 'dark' : 'light';
    for (const d of block[2] .matchAll(/(--[\w-]+)\s*:\s*([^;{}]+)/g))
      entries.set(mode + ':' + d[1], d[2] .trim());
  }
  return entries;
}

export function systemConflicts(s         ) {
  const code = variables(s.code?.css),
    project = variables(s.project?.css);
  return Array.from(code)
    .filter(([k, value]) => project.has(k) && project.get(k) !== value)
    .map(([role, observed]) => ({ role, observed, project: project.get(role), preferred: 'project' }));
}

// Map project token paths to the original CSS names without changing unedited theme values.
function projectCss(source                    , overrides         ) {
  if (!source || !overrides) return source?.css;
  const variables = new Map                ();
  for (const [group, prefix] of Object.entries({
    color: 'color',
    colorDark: 'color',
    radius: 'radius',
    spacing: 'space',
  })) {
    const mode = group === 'colorDark' ? 'dark' : 'light';
    const aliases                         = {
      pageMargin: 'page',
      sectionGap: 'section',
      cardPadding: 'card',
    };
    for (const [name, token] of Object.entries((overrides[group]          ) ?? {})) {
      const value = (token          )?.$value;
      if (typeof value !== 'string' && typeof value !== 'number') continue;
      if (/[;{}<>]/.test(String(value))) throw Error('Expected a single CSS value');
      const slug =
        (group === 'spacing' ? aliases[name] : undefined) ??
        name.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase();
      variables.set(mode + ':--' + prefix + '-' + slug, String(value));
    }
  }
  return source.css.replace(/([^{}]*)\{([^{}]+)\}/g, (block, selector        ) => {
    const mode = selector.includes('dark') ? 'dark' : 'light';
    return block.replace(/(--[\w-]+)\s*:\s*([^;{}]+)/g, (decl        , key        ) => {
      const value = variables.get(mode + ':' + key);
      return value === undefined ? decl : key + ': ' + value;
    });
  });
}

export function updateSystem(root        , patch         , previewOnly = false) {
  const apply = () => {
    const sources = readSystem(root);
    const combined = { ...sources, ...patch };
    if (patch.overrides) combined.overrides = merge(sources.overrides ?? {}, patch.overrides);
    const conflicts = systemConflicts(combined);
    const tokens = merge(
      merge(combined.code?.tokens ?? {}, combined.project?.tokens ?? {}),
      combined.overrides ?? {},
    );
    const css = [
      combined.code?.css,
      projectCss(combined.project, combined.overrides),
      combined.overrides && compileTokensToCss(combined.overrides),
    ]
      .filter(Boolean)
      .join('\n');
    const guide = [combined.project?.guide, combined.code?.guide].filter(Boolean).join('\n\n');
    if (!previewOnly) {
      atomicWriteJson(resolveDesignPath(root, 'system-sources.json'), combined);
      atomicWriteJson(resolveDesignPath(root, 'tokens.json'), tokens);
      atomicWriteFile(resolveDesignPath(root, 'tokens.css'), css);
      if (guide) atomicWriteFile(resolveDesignPath(root, 'DESIGN.md'), guide);
    }
    return { tokens, css, conflicts };
  };
  return previewOnly ? apply() : withBoardLock(root, 'system-sources', apply);
}
