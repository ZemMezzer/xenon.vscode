import { readFileSync, writeFileSync } from "node:fs";

const read = relative => readFileSync(new URL(relative, import.meta.url), "utf8");
const { keywords, contextualOperations, fixedTokens, suffixes, reservedPrefix } = JSON.parse(read("./editor-vocabulary.json"));
const escape = text => text.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&");
const choices = values => [...values].sort((a, b) => b.length - a.length || (a < b ? -1 : a > b ? 1 : 0))
  .map(escape).join("|");
function except(words, special) {
  for (const word of special)
    if (!words.includes(word)) throw new Error("Unknown specialized keyword " + word);
  return words.filter(word => !special.includes(word));
}
const punctuation = new Set(["OpenParenthesisToken", "CloseParenthesisToken", "OpenBraceToken", "CloseBraceToken",
  "OpenBracketToken", "CloseBracketToken", "SemicolonToken", "CommaToken", "ColonToken", "DotToken", "AtToken"]);
const suffixPattern = family => Object.entries(suffixes).filter(([, kind]) => kind === family)
  .map(([text]) => [...text].map(letter => "[" + letter + letter.toUpperCase() + "]").join(""))
  .sort((a, b) => b.length - a.length).join("|");
const variables = {
  ...Object.fromEntries(Object.entries(keywords).map(([category, words]) => [category, choices(words)])),
  identifier: "(?!" + escape(reservedPrefix) + ")[\\p{L}_][\\p{L}\\p{Nd}_]*",
  reservedPrefix: escape(reservedPrefix),
  contextualOperations: choices(contextualOperations),
  capitalizedIdentifier: "\\p{Lu}[\\p{L}\\p{Nd}_]*",
  identifierPart: "[\\p{L}\\p{Nd}_]",
  ordinaryModifiers: choices(except(keywords.Modifier, ["operator"])),
  ordinaryDeclarations: choices(except(keywords.DeclarationKeyword, ["using", "var", "where", "allocator"])),
  typeIntroducers: choices(except(keywords.DeclarationKeyword, ["using", "var", "where", "namespace"])),
  genericTypeKeywords: choices(except(keywords.TypeKeyword, ["function"])),
  operators: choices(Object.entries(fixedTokens).filter(([, kind]) => !punctuation.has(kind)).map(([text]) => text)),
  integerSuffix: suffixPattern("integer"),
  floatSuffix: suffixPattern("float")
};
const template = JSON.parse(read("./xenon.tmLanguage.template.json"));
const grammar = JSON.stringify(template, (_key, value) =>
  typeof value === "string" ? value.replace(/\{\{(\w+)\}\}/g, (_, name) => {
    if (!Object.hasOwn(variables, name)) throw new Error("Unknown grammar placeholder " + name);
    return variables[name];
  }) : value, 2) + "\n";
const output = new URL("../syntaxes/xenon.tmLanguage.json", import.meta.url);
if (process.argv[2] === "--write") {
  writeFileSync(output, grammar);
} else if (process.argv[2] === "--check") {
  if (readFileSync(output, "utf8").replaceAll("\r\n", "\n") !== grammar) {
    console.error("The TextMate grammar is stale. Run npm run generate:grammar and review the diff.");
    process.exitCode = 1;
  }
} else {
  throw new Error("Expected --write or --check");
}
