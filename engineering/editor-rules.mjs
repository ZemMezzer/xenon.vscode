import { coreModule } from "./xenon-contracts.mjs";

const { checkContract } = await coreModule("semantic-contracts.mjs");
const text = value => typeof value === "string" && value.trim().length > 0;
const any = (items, predicate) => Array.isArray(items) && items.some(predicate);

export const rules = {
  lexical: {
    capability: "lexical", cursor: true, tokenOffset: true, fields: { text, scope: value => text(value) && value !== "source.xenon" },
    matches: (a, value, site, anchor) => anchor.spelling === a.text && value?.text === a.text && value.start === anchor.offset &&
      any(value.scopes, scope => scope === a.scope),
  },
  editorRenameRejected: {
    capability: "rename", cursor: true, tokenOffset: true, fields: { message: text, symbol: text },
    matches: (a, value, site, anchor, context) => context.layer === "editor" &&
      anchor.symbol === a.symbol && value?.editorError === a.message,
  },
  literalDelimiter: {
    capability: "lexical", cursor: true, tokenOffset: true,
    fields: { quote: value => value === "'" || value === '"', scope: value => text(value) && value !== "source.xenon" },
    matches(a, actual, site, anchor) {
      const kind = a.quote === "'" ? "CharacterLiteralToken" : "StringLiteralToken";
      return anchor.tokenKind === kind && anchor.spelling.startsWith(a.quote) && anchor.spelling.endsWith(a.quote) &&
        actual?.text === a.quote && actual.start === anchor.offset && actual.scopes?.includes(a.scope);
    },
  },
  lexicalTrivia: {
    capability: "lexical", fields: { marker: text, text, scope: scope => text(scope) && scope !== "source.xenon", trivia: kind => ["documentation", "directive"].includes(kind) },
    matches(a, value, site, anchor, context) {
      const marker = context.site(a.marker);
      return context.queryAt === a.marker && site.uri === marker.uri && anchor.trivia?.start === marker.offset &&
        anchor.trivia.kind === a.trivia && anchor.trivia.spelling.startsWith(a.text) &&
        value?.text === a.text && value.start === marker.offset && value.scopes?.includes(a.scope);
    },
  },
};

export function checkEditorContract(contract, context) {
  return checkContract(contract, { ...context, renameRefused: (actual, message) => actual?.editorError === message }, {
    rules,
    completionItems: items => items.filter(item => !(item?.kind === 15 && item.insertTextFormat === 2)),
  });
}
