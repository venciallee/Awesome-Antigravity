// Shared by token storage and the serialized browser paint probe. Keep the
// literal alpha: rounding a translucent edge to eight-bit hex can change it.
export function isRoleColor(value: string): boolean {
  if (typeof value !== 'string' || value.length > 96) return false;
  if (/^#(?:[a-f0-9]{3,4}|[a-f0-9]{6}|[a-f0-9]{8})$/i.test(value)) return true;
  const match =
    /^(rgba?)\([ \t]*(\d{1,3})[ \t]*,[ \t]*(\d{1,3})[ \t]*,[ \t]*(\d{1,3})[ \t]*(?:,[ \t]*(0|1|0?\.\d{1,6}|1\.0{1,6})[ \t]*)?\)$/i.exec(
      value,
    );
  return (
    !!match &&
    (match[1]!.length === 4) === (match[5] !== undefined) &&
    match.slice(2, 5).every((channel) => Number(channel) <= 255)
  );
}
