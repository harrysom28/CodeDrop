let pending: string | null = null;

/** The in-app path of a link, whether it came as `codedrop://match/1`, an Expo Go address or a plain path. */
export const pathOf = (link: string) =>
  '/' + link.replace(/^.*\/--(?=\/|$)/, '').replace(/^[a-z][\w.+-]*:\/\//i, '').replace(/^\/+/, '');

export const holdLink = (link: string) => {
  pending = pathOf(link);
};
export function takeLink(): string | null {
  const link = pending;
  pending = null;
  return link;
}
