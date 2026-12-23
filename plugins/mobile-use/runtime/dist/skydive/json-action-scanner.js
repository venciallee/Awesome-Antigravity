const ACTION_LIST_KEYS = new Set(['actions', 'commands']);
const ROOT_DEPTH = 1;
const LIST_DEPTH = 2;

/**
 * Finds complete action objects in a `{"actions":[...]}` reply while it is still streaming in.
 * Follows strings and nesting, so a brace inside text never ends an action early.
 */
export class JsonActionScanner {
          depth = 0;
          inString = false;
          escaped = false;
          lastRootString = '';
          inActionList = false;
          listFinished = false;
          item = '';

  /** Returns the JSON text of every action that this piece of the reply completes. */
  push(text        )           {
    const completed           = [];
    for (const ch of text) {
      const startsItem = !this.inString && ch === '{' && this.inActionList && this.depth === LIST_DEPTH;
      if (this.item || startsItem) this.item += ch;

      if (this.inString) {
        this.readStringChar(ch);
      } else if (ch === '"') {
        this.inString = this.depth > 0;
        if (this.depth === ROOT_DEPTH) this.lastRootString = '';
      } else if (ch === '{' || ch === '[') {
        if (ch === '[' && this.depth === ROOT_DEPTH && !this.listFinished) {
          this.inActionList = ACTION_LIST_KEYS.has(this.lastRootString);
        }
        this.depth += 1;
      } else if (ch === '}' || ch === ']') {
        this.depth -= 1;
        if (this.item && this.depth === LIST_DEPTH) {
          completed.push(this.item);
          this.item = '';
        }
        if (this.inActionList && this.depth === ROOT_DEPTH) {
          this.inActionList = false;
          this.listFinished = true;
        }
      }
    }
    return completed;
  }

          readStringChar(ch        )       {
    if (this.escaped) {
      this.escaped = false;
    } else if (ch === '\\') {
      this.escaped = true;
    } else if (ch === '"') {
      this.inString = false;
      return;
    }
    if (this.depth === ROOT_DEPTH) this.lastRootString += ch;
  }
}
