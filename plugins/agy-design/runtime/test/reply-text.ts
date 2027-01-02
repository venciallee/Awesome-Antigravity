/** A probe may put pictures between its summary and the diagnostics. */
export function replyText(blocks: readonly { type?: string; text?: string }[]): string {
  return blocks.filter(block => block.type === 'text').map(block => block.text).join('\n');
}
