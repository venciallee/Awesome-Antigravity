/**
 * Zero-dependency Sort-Tile-Recursive (STR) R-Tree spatial index for 50–500+ artboards.
 * Supports O(N log N) bulk loading, O(log N + k) viewport & point queries,
 * and O(log N) incremental insert/remove/update on board drag.
 */

export interface AABB {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface SpatialItem extends AABB {
  id: string;
}

interface RTreeNode<T extends SpatialItem> extends AABB {
  leaf: boolean;
  height: number;
  children: Array<RTreeNode<T> | T>;
}

export function intersectsAABB(a: AABB, b: AABB): boolean {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
}

export function containsPointAABB(box: AABB, x: number, y: number): boolean {
  return x >= box.minX && x <= box.maxX && y >= box.minY && y <= box.maxY;
}

function boxArea(box: AABB): number {
  return Math.max(0, box.maxX - box.minX) * Math.max(0, box.maxY - box.minY);
}

function enlargedArea(a: AABB, b: AABB): number {
  const w = Math.max(a.maxX, b.maxX) - Math.min(a.minX, b.minX);
  const h = Math.max(a.maxY, b.maxY) - Math.min(a.minY, b.minY);
  return Math.max(0, w) * Math.max(0, h);
}

function createEmptyNode<T extends SpatialItem>(leaf: boolean, height: number): RTreeNode<T> {
  return {
    leaf,
    height,
    children: [],
    minX: Infinity,
    minY: Infinity,
    maxX: -Infinity,
    maxY: -Infinity,
  };
}

function recomputeNodeBBox<T extends SpatialItem>(node: RTreeNode<T>): void {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const children = node.children;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (!child) continue;
    if (child.minX < minX) minX = child.minX;
    if (child.minY < minY) minY = child.minY;
    if (child.maxX > maxX) maxX = child.maxX;
    if (child.maxY > maxY) maxY = child.maxY;
  }
  node.minX = minX;
  node.minY = minY;
  node.maxX = maxX;
  node.maxY = maxY;
}

function extendNodeBBox<T extends SpatialItem>(node: RTreeNode<T>, box: AABB): void {
  if (box.minX < node.minX) node.minX = box.minX;
  if (box.minY < node.minY) node.minY = box.minY;
  if (box.maxX > node.maxX) node.maxX = box.maxX;
  if (box.maxY > node.maxY) node.maxY = box.maxY;
}

function compareMinX(a: AABB, b: AABB): number {
  return a.minX - b.minX;
}

function compareMinY(a: AABB, b: AABB): number {
  return a.minY - b.minY;
}

export class STRTree<T extends SpatialItem> {
  private readonly maxEntries: number;
  private readonly minEntries: number;
  private root: RTreeNode<T>;
  private readonly itemsById: Map<string, T>;

  constructor(maxEntries = 9) {
    this.maxEntries = Math.max(4, maxEntries);
    this.minEntries = Math.max(2, Math.ceil(this.maxEntries * 0.4));
    this.root = createEmptyNode<T>(true, 1);
    this.itemsById = new Map<string, T>();
  }

  public size(): number {
    return this.itemsById.size;
  }

  public clear(): void {
    this.root = createEmptyNode<T>(true, 1);
    this.itemsById.clear();
  }

  public get(id: string): T | undefined {
    return this.itemsById.get(id);
  }

  public all(): T[] {
    return Array.from(this.itemsById.values());
  }

  /** Bulk-load items using Sort-Tile-Recursive (STR) packing for near-optimal query overlap. */
  public bulkLoad(items: readonly T[]): void {
    this.clear();
    if (items.length === 0) return;

    const deduped: T[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!item) continue;
      this.itemsById.set(item.id, item);
      deduped.push(item);
    }

    if (deduped.length <= this.maxEntries) {
      this.root.children = deduped.slice();
      recomputeNodeBBox(this.root);
      return;
    }

    this.root = this.buildStrSubtree(deduped, 0, deduped.length - 1, 0);
  }

  private buildStrSubtree(items: T[], left: number, right: number, height: number): RTreeNode<T> {
    const count = right - left + 1;
    let M = this.maxEntries;

    if (count <= M) {
      const leaf = createEmptyNode<T>(true, 1);
      leaf.children = items.slice(left, right + 1);
      recomputeNodeBBox(leaf);
      return leaf;
    }

    let targetHeight = height;
    if (targetHeight === 0) {
      targetHeight = Math.ceil(Math.log(count) / Math.log(M));
      M = Math.ceil(count / Math.pow(M, targetHeight - 1));
    }

    const node = createEmptyNode<T>(false, targetHeight);
    const itemsPerChild = Math.ceil(count / M);
    const sliceSize = itemsPerChild * Math.ceil(Math.sqrt(M));

    // Sort slice range by minX
    const rangeSlice = items.slice(left, right + 1).sort(compareMinX);
    for (let i = 0; i < rangeSlice.length; i++) {
      const entry = rangeSlice[i];
      if (entry) items[left + i] = entry;
    }

    for (let i = left; i <= right; i += sliceSize) {
      const sliceRight = Math.min(i + sliceSize - 1, right);
      // Sort vertical strip by minY
      const strip = items.slice(i, sliceRight + 1).sort(compareMinY);
      for (let k = 0; k < strip.length; k++) {
        const entry = strip[k];
        if (entry) items[i + k] = entry;
      }

      for (let j = i; j <= sliceRight; j += itemsPerChild) {
        const childRight = Math.min(j + itemsPerChild - 1, sliceRight);
        node.children.push(this.buildStrSubtree(items, j, childRight, targetHeight - 1));
      }
    }

    recomputeNodeBBox(node);
    return node;
  }

  /** Iterative O(log N + k) viewport intersection query (zero recursion overhead). */
  public queryViewport(bbox: AABB): T[] {
    const result: T[] = [];
    if (this.itemsById.size === 0 || !intersectsAABB(bbox, this.root)) {
      return result;
    }

    const stack: Array<RTreeNode<T>> = [this.root];
    while (stack.length > 0) {
      const node = stack.pop();
      if (!node) continue;
      const children = node.children;
      if (node.leaf) {
        for (let i = 0; i < children.length; i++) {
          const item = children[i] as T | undefined;
          if (item && intersectsAABB(bbox, item)) {
            result.push(item);
          }
        }
      } else {
        for (let i = 0; i < children.length; i++) {
          const child = children[i] as RTreeNode<T> | undefined;
          if (child && intersectsAABB(bbox, child)) {
            stack.push(child);
          }
        }
      }
    }

    return result;
  }

  /** Fast O(log N + k) point hit-test query. */
  public queryPoint(x: number, y: number): T[] {
    const result: T[] = [];
    if (this.itemsById.size === 0 || !containsPointAABB(this.root, x, y)) {
      return result;
    }

    const stack: Array<RTreeNode<T>> = [this.root];
    while (stack.length > 0) {
      const node = stack.pop();
      if (!node) continue;
      const children = node.children;
      if (node.leaf) {
        for (let i = 0; i < children.length; i++) {
          const item = children[i] as T | undefined;
          if (item && containsPointAABB(item, x, y)) {
            result.push(item);
          }
        }
      } else {
        for (let i = 0; i < children.length; i++) {
          const child = children[i] as RTreeNode<T> | undefined;
          if (child && containsPointAABB(child, x, y)) {
            stack.push(child);
          }
        }
      }
    }

    return result;
  }

  /** Insert a single item in O(log N). Replaces existing item with same id. */
  public insert(item: T): void {
    if (this.itemsById.has(item.id)) {
      this.remove(item.id);
    }
    this.itemsById.set(item.id, item);

    const path: Array<RTreeNode<T>> = [];
    let node = this.root;
    while (!node.leaf) {
      path.push(node);
      let bestChild: RTreeNode<T> | undefined;
      let minEnlargement = Infinity;
      let minArea = Infinity;
      for (let i = 0; i < node.children.length; i++) {
        const candidate = node.children[i] as RTreeNode<T> | undefined;
        if (!candidate) continue;
        const area = boxArea(candidate);
        const enlargement = enlargedArea(candidate, item) - area;
        if (enlargement < minEnlargement || (enlargement === minEnlargement && area < minArea)) {
          minEnlargement = enlargement;
          minArea = area;
          bestChild = candidate;
        }
      }
      if (!bestChild) break;
      node = bestChild;
    }

    path.push(node);
    node.children.push(item);
    extendNodeBBox(node, item);

    // Handle splits bottom-up
    let level = path.length - 1;
    while (level >= 0) {
      const current = path[level];
      if (!current || current.children.length <= this.maxEntries) {
        if (current) extendNodeBBox(current, item);
        level--;
        continue;
      }

      const splitSibling = this.splitNode(current);
      if (level === 0) {
        const newRoot = createEmptyNode<T>(false, current.height + 1);
        newRoot.children.push(current, splitSibling);
        recomputeNodeBBox(newRoot);
        this.root = newRoot;
      } else {
        const parent = path[level - 1];
        if (parent) {
          parent.children.push(splitSibling);
          recomputeNodeBBox(parent);
        }
      }
      level--;
    }
  }

  private splitNode(node: RTreeNode<T>): RTreeNode<T> {
    const children = node.children;
    const widthX = node.maxX - node.minX;
    const widthY = node.maxY - node.minY;
    children.sort(widthX >= widthY ? compareMinX : compareMinY);

    const splitIdx = Math.max(this.minEntries, Math.floor(children.length / 2));
    const rightHalf = children.splice(splitIdx);
    const sibling = createEmptyNode<T>(node.leaf, node.height);
    sibling.children = rightHalf;

    recomputeNodeBBox(node);
    recomputeNodeBBox(sibling);
    return sibling;
  }

  /** Remove item by id in O(log N). Returns true if removed. */
  public remove(id: string): boolean {
    const existing = this.itemsById.get(id);
    if (!existing) return false;
    this.itemsById.delete(id);

    const removed = this.removeFromSubtree(this.root, existing);
    if (removed) {
      while (!this.root.leaf && this.root.children.length === 1) {
        const onlyChild = this.root.children[0] as RTreeNode<T> | undefined;
        if (!onlyChild) break;
        this.root = onlyChild;
      }
      if (this.itemsById.size === 0) {
        this.root = createEmptyNode<T>(true, 1);
      } else {
        recomputeNodeBBox(this.root);
      }
    }
    return removed;
  }

  private removeFromSubtree(node: RTreeNode<T>, target: T): boolean {
    if (!intersectsAABB(node, target)) return false;

    if (node.leaf) {
      for (let i = 0; i < node.children.length; i++) {
        const child = node.children[i] as T | undefined;
        if (child && child.id === target.id) {
          node.children.splice(i, 1);
          recomputeNodeBBox(node);
          return true;
        }
      }
      return false;
    }

    for (let i = 0; i < node.children.length; i++) {
      const child = node.children[i] as RTreeNode<T> | undefined;
      if (child && this.removeFromSubtree(child, target)) {
        if (child.children.length === 0) {
          node.children.splice(i, 1);
        }
        recomputeNodeBBox(node);
        return true;
      }
    }

    return false;
  }

  /** Update an item's bounding box in O(log N) (used on artboard drag/resize). */
  public update(item: T): void {
    this.remove(item.id);
    this.insert(item);
  }
}
