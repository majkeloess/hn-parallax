export interface SenderLike {
  id?: string | undefined;
  url?: string | undefined;
}

const HN_ORIGIN = "https://news.ycombinator.com";

export function isExtensionPageSender(
  sender: SenderLike | undefined,
  extensionId: string,
  extensionOriginUrl: string,
): boolean {
  if (!sender || !extensionId || sender.id !== extensionId) return false;
  if (typeof sender.url !== "string") return false;
  return sender.url.startsWith(extensionOriginUrl);
}

export function isOpenDigestSender(
  sender: SenderLike | undefined,
  extensionId: string,
  extensionOriginUrl: string,
): boolean {
  if (isExtensionPageSender(sender, extensionId, extensionOriginUrl)) return true;
  if (!sender || !extensionId || sender.id !== extensionId) return false;
  if (typeof sender.url !== "string") return false;
  try {
    return new URL(sender.url).origin === HN_ORIGIN;
  } catch {
    return false;
  }
}
