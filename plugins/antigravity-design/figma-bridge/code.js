// Antigravity Design -> Figma Local Plugin Bridge (works on Figma Free Starter plans)
// Idempotent sync reconciler: updates existing frames, children, and Figma Variables in place
// using syncKey + node.setPluginData('agy:syncKey') while preserving manual positions and annotations.

figma.showUI(__html__, { width: 440, height: 420, themeColors: true });

const SYNC_KEY_PROP = 'agy:syncKey';
const HASH_PROP = 'agy:lastHash';
const ARCHIVE_GROUP_NAME = '_agy-removed';

function hexToRgb(hex) {
  const clean = (hex || '141413').replace(/^#/, '');
  const full = clean.length === 3
    ? clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2]
    : clean.padEnd(6, '0');
  return {
    r: parseInt(full.slice(0, 2), 16) / 255,
    g: parseInt(full.slice(2, 4), 16) / 255,
    b: parseInt(full.slice(4, 6), 16) / 255,
  };
}

async function loadBestFont(family, weight) {
  const style = weight >= 700 ? 'Bold' : weight >= 600 ? 'Semi Bold' : weight >= 500 ? 'Medium' : 'Regular';
  const candidates = [
    { family: family || 'Inter', style },
    { family: 'Inter', style },
    { family: 'Inter', style: 'Regular' },
    { family: 'Roboto', style: 'Regular' },
  ];
  for (const fontName of candidates) {
    try {
      await figma.loadFontAsync(fontName);
      return fontName;
    } catch (_err) {
      // Try next fallback font
    }
  }
  return { family: 'Inter', style: 'Regular' };
}

async function reconcileVariables(variables, preferredCollectionId) {
  if (!Array.isArray(variables) || variables.length === 0) {
    return { collectionId: preferredCollectionId, created: 0, updated: 0 };
  }
  if (!figma.variables || typeof figma.variables.createVariableCollection !== 'function') {
    return { collectionId: preferredCollectionId, created: 0, updated: 0 };
  }

  let created = 0;
  let updated = 0;
  let collection = null;

  try {
    const existingCols =
      typeof figma.variables.getLocalVariableCollectionsAsync === 'function'
        ? await figma.variables.getLocalVariableCollectionsAsync()
        : [];
    collection =
      existingCols.find((c) => preferredCollectionId && c.id === preferredCollectionId) ||
      existingCols.find((c) => c.name === 'Antigravity Design Tokens') ||
      figma.variables.createVariableCollection('Antigravity Design Tokens');

    const modeId = collection.defaultModeId;
    const existingVars = new Map();
    if (typeof figma.variables.getVariableByIdAsync === 'function') {
      for (const vid of collection.variableIds || []) {
        const vObj = await figma.variables.getVariableByIdAsync(vid);
        if (vObj) existingVars.set(vObj.name, vObj);
      }
    }

    for (const v of variables) {
      try {
        const figmaType = v.type === 'COLOR' ? 'COLOR' : v.type === 'FLOAT' ? 'FLOAT' : 'STRING';
        const varName = String(v.name).replaceAll('-', '/');
        let variable = existingVars.get(varName);
        if (!variable) {
          variable = figma.variables.createVariable(varName, collection, figmaType);
          created++;
        } else {
          updated++;
        }

        if (figmaType === 'COLOR') {
          const rgb = hexToRgb(String(v.value));
          variable.setValueForMode(modeId, { r: rgb.r, g: rgb.g, b: rgb.b, a: 1 });
        } else if (figmaType === 'FLOAT') {
          variable.setValueForMode(modeId, Number(v.value) || 0);
        } else {
          variable.setValueForMode(modeId, String(v.value));
        }
      } catch (_err) {
        // Skip unsupported variable name/value
      }
    }
  } catch (_err) {
    // Variable API unavailable on older editor state
  }

  return { collectionId: collection ? collection.id : preferredCollectionId, created, updated };
}

function buildPageSyncIndex(container) {
  const index = new Map();
  if (!container || typeof container.findAll !== 'function') return index;
  const tagged = container.findAll((n) => {
    try {
      return Boolean(n.getPluginData && n.getPluginData(SYNC_KEY_PROP));
    } catch (_err) {
      return false;
    }
  });
  for (const node of tagged) {
    const key = node.getPluginData(SYNC_KEY_PROP);
    if (key && !index.has(key)) {
      index.set(key, node);
    }
  }
  return index;
}

async function resolveExistingNode(ir, syncIndex) {
  const syncKey = ir.syncKey || ir.id;
  if (ir.figmaNodeId && typeof figma.getNodeByIdAsync === 'function') {
    try {
      const byId = await figma.getNodeByIdAsync(ir.figmaNodeId);
      if (byId && byId.getPluginData && byId.getPluginData(SYNC_KEY_PROP) === syncKey) {
        return byId;
      }
    } catch (_err) {
      // Fallback to syncKey scan
    }
  }
  return syncKey ? syncIndex.get(syncKey) || null : null;
}

function moveRemovedChildrenToArchive(parentFrame, activeSyncKeys) {
  const toArchive = [];
  for (const child of parentFrame.children) {
    if (child.name === ARCHIVE_GROUP_NAME) continue;
    const key = child.getPluginData ? child.getPluginData(SYNC_KEY_PROP) : '';
    // Preserve manual designer annotations (nodes without agy:syncKey) completely untouched!
    if (key && !activeSyncKeys.has(key)) {
      toArchive.push(child);
    }
  }
  if (toArchive.length === 0) return 0;

  let archiveFrame = parentFrame.children.find((c) => c.name === ARCHIVE_GROUP_NAME && c.type === 'FRAME');
  if (!archiveFrame) {
    archiveFrame = figma.createFrame();
    archiveFrame.name = ARCHIVE_GROUP_NAME;
    archiveFrame.visible = false;
    archiveFrame.fills = [];
    parentFrame.appendChild(archiveFrame);
  }
  for (const node of toArchive) {
    archiveFrame.appendChild(node);
  }
  return toArchive.length;
}

async function reconcileNode(ir, parentHasAutoLayout, isTopLevelBoard, syncIndex, stats, syncPatch) {
  const syncKey = ir.syncKey || ir.id || ir.name;
  const existing = await resolveExistingNode(ir, syncIndex);

  // Skip unchanged subtrees to preserve manual overrides on untouched nodes
  if (existing && ir.contentHash && existing.getPluginData(HASH_PROP) === ir.contentHash) {
    stats.skipped++;
    syncPatch[syncKey] = {
      figmaNodeId: existing.id,
      figmaPageId: figma.currentPage.id,
      lastSyncedHash: ir.contentHash,
      lastSyncedAt: new Date().toISOString(),
      ...(isTopLevelBoard ? { preservePosition: true } : {}),
    };
    return existing;
  }

  let node = existing;
  const createdNew = !node || (ir.type === 'SVG' && node.type !== 'FRAME') || (ir.type === 'TEXT' && node.type !== 'TEXT');

  if (ir.type === 'SVG' && ir.svgMarkup) {
    const freshSvg = figma.createNodeFromSvg(ir.svgMarkup);
    freshSvg.name = ir.name || ir.id || 'SVG';
    if (!parentHasAutoLayout) {
      freshSvg.x = existing ? existing.x : ir.x || 0;
      freshSvg.y = existing ? existing.y : ir.y || 0;
    }
    if (ir.width && ir.height) {
      freshSvg.resize(Math.max(1, ir.width), Math.max(1, ir.height));
    }
    if (existing && existing.parent) {
      const idx = existing.parent.children.indexOf(existing);
      existing.parent.insertChild(Math.max(0, idx), freshSvg);
      existing.remove();
      stats.updated++;
    } else {
      stats.created++;
    }
    node = freshSvg;
  } else if (ir.type === 'TEXT') {
    if (!node || node.type !== 'TEXT') {
      node = figma.createText();
      stats.created++;
    } else {
      stats.updated++;
    }
    node.name = ir.name || ir.id || 'Text';
    const fontName = await loadBestFont(ir.fontFamily, ir.fontWeight || 400);
    node.fontName = fontName;
    node.fontSize = ir.fontSize || 15;
    node.characters = ir.text || '';
    node.fills = [{ type: 'SOLID', color: hexToRgb(ir.textColorHex || '141413') }];
    if (!parentHasAutoLayout && createdNew) {
      node.x = ir.x || 0;
      node.y = ir.y || 0;
    }
    if (ir.width) {
      node.resize(Math.max(16, ir.width), Math.max(16, ir.height || 24));
    }
  } else if (ir.type === 'RECTANGLE') {
    if (!node || node.type !== 'RECTANGLE') {
      node = figma.createRectangle();
      stats.created++;
    } else {
      stats.updated++;
    }
    node.name = ir.name || ir.id || 'Rectangle';
    node.resize(Math.max(1, ir.width || 100), Math.max(1, ir.height || 40));
    if (!parentHasAutoLayout && createdNew) {
      node.x = ir.x || 0;
      node.y = ir.y || 0;
    }
    if (ir.cornerRadius) node.cornerRadius = ir.cornerRadius;
    if (ir.fillHex) {
      node.fills = [{ type: 'SOLID', color: hexToRgb(ir.fillHex), opacity: ir.fillAlpha ?? 1 }];
    }
  } else {
    // FRAME with Auto Layout
    if (!node || node.type !== 'FRAME') {
      node = figma.createFrame();
      stats.created++;
    } else {
      stats.updated++;
    }
    node.name = ir.name || ir.id || 'Frame';
    node.resize(Math.max(1, ir.width || 393), Math.max(1, ir.height || 852));

    // CRITICAL: Preserve manual designer (x, y) placement on existing top-level board frames!
    if (!parentHasAutoLayout && (!existing || !isTopLevelBoard)) {
      node.x = ir.x || 0;
      node.y = ir.y || 0;
    }
    if (ir.cornerRadius) node.cornerRadius = ir.cornerRadius;
    if (ir.fillHex) {
      node.fills = [{ type: 'SOLID', color: hexToRgb(ir.fillHex), opacity: ir.fillAlpha ?? 1 }];
    } else {
      node.fills = [];
    }
    if (ir.strokeHex && ir.strokeWeight) {
      node.strokes = [{ type: 'SOLID', color: hexToRgb(ir.strokeHex) }];
      node.strokeWeight = ir.strokeWeight;
    }

    const hasAuto = ir.layoutMode === 'HORIZONTAL' || ir.layoutMode === 'VERTICAL';
    if (hasAuto) {
      node.layoutMode = ir.layoutMode;
      node.itemSpacing = ir.itemSpacing || 0;
      node.paddingTop = ir.paddingTop || 0;
      node.paddingRight = ir.paddingRight || 0;
      node.paddingBottom = ir.paddingBottom || 0;
      node.paddingLeft = ir.paddingLeft || 0;
      if (ir.primaryAxisAlignItems) node.primaryAxisAlignItems = ir.primaryAxisAlignItems;
      if (ir.counterAxisAlignItems) node.counterAxisAlignItems = ir.counterAxisAlignItems;
    }

    const activeChildKeys = new Set();
    for (const childIr of ir.children || []) {
      const childKey = childIr.syncKey || childIr.id || childIr.name;
      activeChildKeys.add(childKey);
      const childNode = await reconcileNode(childIr, hasAuto, false, syncIndex, stats, syncPatch);
      if (childNode.parent !== node) {
        node.appendChild(childNode);
      }
    }
    stats.archived += moveRemovedChildrenToArchive(node, activeChildKeys);
  }

  if (node && node.setPluginData) {
    node.setPluginData(SYNC_KEY_PROP, syncKey);
    if (ir.contentHash) node.setPluginData(HASH_PROP, ir.contentHash);
    syncIndex.set(syncKey, node);
  }

  syncPatch[syncKey] = {
    figmaNodeId: node.id,
    figmaPageId: figma.currentPage.id,
    lastSyncedHash: ir.contentHash || '',
    lastSyncedAt: new Date().toISOString(),
    ...(isTopLevelBoard ? { preservePosition: true } : {}),
  };
  return node;
}

figma.ui.onmessage = async (msg) => {
  if (msg.type !== 'import-ir') return;
  try {
    const doc = JSON.parse(msg.payload);
    if (!doc || !Array.isArray(doc.boards)) {
      throw new Error('Invalid figma-ir.json: missing boards[]');
    }

    const syncIndex = buildPageSyncIndex(figma.currentPage);
    const varResult = await reconcileVariables(doc.variables || [], doc.variableCollectionId);
    const stats = { created: 0, updated: 0, skipped: 0, archived: 0 };
    const syncPatch = {};
    const touchedFrames = [];

    for (const boardIr of doc.boards) {
      const frame = await reconcileNode(boardIr, false, true, syncIndex, stats, syncPatch);
      if (frame.parent !== figma.currentPage) {
        figma.currentPage.appendChild(frame);
      }
      touchedFrames.push(frame);
    }

    if (touchedFrames.length > 0) {
      figma.currentPage.selection = touchedFrames;
      figma.viewport.scrollAndZoomIntoView(touchedFrames);
    }

    const updatedSyncMap = {
      schemaVersion: 1,
      updatedAt: new Date().toISOString(),
      figma: {
        ...(varResult.collectionId ? { variableCollectionId: varResult.collectionId } : {}),
        nodes: syncPatch,
      },
    };

    figma.ui.postMessage({
      type: 'done',
      summary:
        `Synced ${touchedFrames.length} board(s): ` +
        `${stats.created} created, ${stats.updated} updated, ${stats.skipped} unchanged, ` +
        `${stats.archived} moved to ${ARCHIVE_GROUP_NAME}; ` +
        `Variables: ${varResult.created} created, ${varResult.updated} updated.`,
      syncMapJson: JSON.stringify(updatedSyncMap, null, 2),
    });
  } catch (err) {
    figma.ui.postMessage({ type: 'error', message: String(err) });
  }
};
