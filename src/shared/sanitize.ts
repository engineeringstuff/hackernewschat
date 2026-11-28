import { decode } from "he";
import sanitize from "sanitize-html";
import type { IOptions, Transformer } from "sanitize-html";

const transformAnchor: Transformer = (tagName, attribs) => ({
  tagName,
  attribs: {
    ...attribs,
    rel: "nofollow noreferrer"
  }
});

const OPTIONS: IOptions = {
  allowedTags: ["p", "i", "b", "a", "pre", "code", "blockquote"],
  allowedAttributes: {
    a: ["href", "rel"]
  },
  allowedSchemes: ["http", "https", "mailto"],
  allowedSchemesAppliedToAttributes: ["href"],
  allowProtocolRelative: false,
  disallowedTagsMode: "discard",
  transformTags: {
    a: transformAnchor
  },
  nonTextTags: ["script", "style", "textarea", "option", "noscript"],
  parseStyleAttributes: false
};

export function sanitizeHtml(dirty: string): string {
  return sanitize(dirty, OPTIONS);
}

export function plainTextFromHtml(dirty: string): string {
  return decode(
    sanitize(dirty, {
      allowedTags: [],
      allowedAttributes: {},
      parseStyleAttributes: false
    })
  );
}

export function truncateText(value: string, maxLength: number): string {
  if (value.length <= maxLength) {
    return value;
  }

  return `${value.slice(0, Math.max(0, maxLength - 1))}…`;
}
