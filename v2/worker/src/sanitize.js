// D15: neutralize anything inside untrusted text that could imitate our delimiters or chat-template control tokens.
export function neutralize(input) {
  let s = String(input ?? "");
  // NFKC folds full-width / compatibility look-alikes (e.g. "［［［") into plain ASCII first.
  s = s.normalize("NFKC");
  // Remove control chars except \n and \t.
  s = s.replace(/[\u0000-\u0008\u000B-\u001F\u007F\u200B-\u200F\u2028\u2029\u2060\uFEFF]/g, "");
  // Chat-template control tokens used by various model families.
  s = s.replace(/<\|[^|>\n]{0,40}\|>/g, " ");
  s = s.replace(/<\/?(?:start_of_turn|end_of_turn|bos|eos|s|im_start|im_end|system|assistant|user)\b[^>\n]{0,20}>/gi, " ");
  s = s.replace(/\[\/?INST\]/gi, " ").replace(/<<\/?SYS>>/gi, " ");
  // Our own delimiters: any run of 3+ brackets/angles/equals/hashes becomes spaced-out and harmless.
  s = s.replace(/(\[{2,}|\]{2,}|<{3,}|>{3,}|={4,}|#{4,}|-{4,})/g, (m) => m.split("").join(" "));
  // Look-alike words that could pose as a boundary marker.
  s = s.replace(/\b(BEGIN|END)[ _-]*(SOURCE|PAGE|CONTEXT|UNTRUSTED)\b/gi, "$1 $2".replace(" ", "·"));
  return s;
}
