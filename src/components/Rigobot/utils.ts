import { TUser } from "../../utils/storeTypes";

export function removeHiddenContent(text: string) {
  // Use a regular expression to match and remove the hidden section
  const regex = /<!--hide[\s\S]*?endhide-->/g;
  const textWithoutHidden = text.replace(regex, "").trim();
  return textWithoutHidden;
}
export const formatInitialMessage = (
  message: string,
  user: TUser,
  stepSlug: string,
  fallbackMessage: string
) => {
  if (!message) return fallbackMessage;

  if (!user || !user.first_name || !stepSlug || !message) return message;
  return message
    .replace("{userName}", user.first_name)
    .replace("{stepSlug}", stepSlug);
};

/**
 * An empty bot message is the placeholder of an answer on its way, and the chat shows it as
 * "thinking". Once nothing is on its way, it has to go, or it stays "thinking" forever.
 */
export const removeEmptyBotMessages = <T extends { type: string; text: string }>(
  messages: T[]
): T[] => messages.filter((message) => message.type !== "bot" || message.text);

export const slugToTitle = (slug: string, uppercase = true) => {
  // Replace all - and _ with spaces and capitalize the first letter of each word

  if (!slug) return "";

  if (typeof slug !== "string") {
    return "";
  }
  let title = slug.replace(/-/g, " ").replace(/_/g, " ");

  if (uppercase) {
    title = title.replace(/\b\w/g, (char) => char.toUpperCase());
  }
  return title;
};
