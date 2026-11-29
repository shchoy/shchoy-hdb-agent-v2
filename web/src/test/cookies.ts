/** The Set-Cookie a BFF response sends for `name`: its decoded value and attributes, or undefined. */
export function setCookie(response: Response, name: string): { value: string; attributes: string } | undefined {
  const header = response.headers.getSetCookie().find((c) => c.startsWith(`${name}=`));
  if (!header) return undefined;
  const [pair, ...attributes] = header.split(";");
  return { value: decodeURIComponent(pair.slice(name.length + 1)), attributes: attributes.join(";") };
}
