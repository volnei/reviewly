import { expect, test } from "bun:test";

import { detectLanguage, highlightLine } from "../src/lib/lang";

test("highlights Solidity in a review diff", () => {
  const language = detectLanguage("src/Vault.sol");
  expect(language).toBe("solidity");
  const contract = highlightLine("contract Vault {", language);
  expect(contract).toContain('<span class="token keyword">contract</span>');
  expect(contract).toContain('<span class="token class-name">Vault</span>');
  expect(highlightLine("uint256 balance;", language)).toContain(
    '<span class="token builtin">uint256</span>',
  );
});
