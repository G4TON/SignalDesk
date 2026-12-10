const VOWEL_INDEPENDENT: Record<string, string> = {
  "अ": "a",
  "आ": "aa",
  "इ": "i",
  "ई": "ee",
  "उ": "u",
  "ऊ": "oo",
  "ऋ": "ri",
  "ए": "e",
  "ऐ": "ai",
  "ओ": "o",
  "औ": "au",
  "ऑ": "o",
  "ऍ": "e",
};

const MATRA: Record<string, string> = {
  "ा": "aa",
  "ि": "i",
  "ी": "ee",
  "ु": "u",
  "ू": "oo",
  "ृ": "ri",
  "े": "e",
  "ै": "ai",
  "ो": "o",
  "ौ": "au",
  "ॉ": "o",
  "ॅ": "e",
};

const CONSONANT: Record<string, string> = {
  "क": "k",
  "ख": "kh",
  "ग": "g",
  "घ": "gh",
  "ङ": "ng",
  "च": "ch",
  "छ": "chh",
  "ज": "j",
  "झ": "jh",
  "ञ": "ny",
  "ट": "t",
  "ठ": "th",
  "ड": "d",
  "ढ": "dh",
  "ण": "n",
  "त": "t",
  "थ": "th",
  "द": "d",
  "ध": "dh",
  "न": "n",
  "प": "p",
  "फ": "ph",
  "ब": "b",
  "भ": "bh",
  "म": "m",
  "य": "y",
  "र": "r",
  "ल": "l",
  "व": "v",
  "श": "sh",
  "ष": "sh",
  "स": "s",
  "ह": "h",
  "ळ": "l",
};

const NUKTA_CONSONANT: Record<string, string> = {
  "क़": "q",
  "ख़": "kh",
  "ग़": "gh",
  "ज़": "z",
  "ड़": "r",
  "ढ़": "rh",
  "फ़": "f",
  "य़": "y",
};

const DEVANAGARI_DIGITS: Record<string, string> = {
  "०": "0",
  "१": "1",
  "२": "2",
  "३": "3",
  "४": "4",
  "५": "5",
  "६": "6",
  "७": "7",
  "८": "8",
  "९": "9",
};

const LOANWORD_PHONETICS: Array<[string, string]> = [
  ["स्टॉप-लॉस", "stop loss"],
  ["स्टॉप", "stop"],
  ["स्टॉक", "stock"],
  ["पोर्टफोलियो", "portfolio"],
  ["ट्रेडिंग", "trading"],
  ["ट्रेड", "trade"],
  ["बैकएंड", "backend"],
  ["रिटर्न", "return"],
  ["सिग्नल", "signal"],
  ["एजेंट", "agent"],
  ["ब्राउज़र", "browser"],
  ["मॉडल", "model"],
  ["स्कैन", "scan"],
  ["ऑडिट", "audit"],
  ["स्क्रीन रीडर", "screen reader"],
  ["पेपर-ट्रेडिंग", "paper trading"],
  ["पेपर", "paper"],
  ["फीड", "feed"],
  ["गाइड", "guide"],
  ["सेक्टर", "sector"],
  ["सेबी", "Sebi"],
  ["एनएसई", "N S E"],
  ["बीएसई", "B S E"],
  ["₹", "rupaye "],
  ["%", " percent"],
];

const HALANT = "्";
const NUKTA = "़";

function isDevanagariConsonantOrVowel(ch: string): boolean {
  return Boolean(CONSONANT[ch] || VOWEL_INDEPENDENT[ch]);
}

function transliterateWord(word: string): string {
  let out = "";
  const chars = Array.from(word);
  let i = 0;

  while (i < chars.length) {
    const ch = chars[i] ?? "";
    const next = chars[i + 1] ?? "";

    if (DEVANAGARI_DIGITS[ch]) {
      out += DEVANAGARI_DIGITS[ch];
      i += 1;
      continue;
    }
    if (ch === "।" || ch === "॥") {
      out += ". ";
      i += 1;
      continue;
    }
    if (VOWEL_INDEPENDENT[ch]) {
      out += VOWEL_INDEPENDENT[ch];
      i += 1;
      continue;
    }

    // Handle nukta pairs (e.g., ज़, फ़) and common conjuncts (क्ष, त्र, ज्ञ)
    let baseRom: string | undefined;
    let consumed = 1;
    if (next === NUKTA && NUKTA_CONSONANT[ch + NUKTA]) {
      baseRom = NUKTA_CONSONANT[ch + NUKTA];
      consumed = 2;
    } else if (
      ch === "क" &&
      next === HALANT &&
      chars[i + 2] === "ष"
    ) {
      baseRom = "ksh";
      consumed = 3;
    } else if (
      ch === "त" &&
      next === HALANT &&
      chars[i + 2] === "र"
    ) {
      baseRom = "tr";
      consumed = 3;
    } else if (
      ch === "ज" &&
      next === HALANT &&
      chars[i + 2] === "ञ"
    ) {
      baseRom = "gy";
      consumed = 3;
    } else if (
      ch === "श" &&
      next === HALANT &&
      chars[i + 2] === "र"
    ) {
      baseRom = "shr";
      consumed = 3;
    } else if (CONSONANT[ch]) {
      baseRom = CONSONANT[ch];
      consumed = 1;
    }

    if (baseRom) {
      const after = chars[i + consumed] ?? "";
      if (after === HALANT) {
        out += baseRom;
        i += consumed + 1;
      } else if (MATRA[after]) {
        out += baseRom + MATRA[after];
        i += consumed + 1;
      } else {
        // Drop trailing implicit schwa 'a' at end of multi-char Hindi words unless single syllable
        const atWordEnd = !after || !isDevanagariConsonantOrVowel(after);
        out += atWordEnd && out.length > 0 ? baseRom : `${baseRom}a`;
        i += consumed;
      }
      continue;
    }

    if (ch === "ं") {
      out += "n";
    } else if (ch === "ँ") {
      out += "n";
    } else if (ch === "ः") {
      out += "h";
    } else if (ch !== HALANT && ch !== NUKTA) {
      out += ch;
    }
    i += 1;
  }

  return out;
}

/**
 * Convert Devanagari Hindi text into audible phonetic Roman-Hindi (Hinglish)
 * so browsers without an OS Hindi TTS voice still speak clear spoken Hindi
 * instead of silently dropping Devanagari characters.
 */
export function transliterateDevanagariToPhonetic(input: string): string {
  let prepared = input;
  for (const [term, replacement] of LOANWORD_PHONETICS) {
    prepared = prepared.split(term).join(replacement);
  }
  return prepared.replace(/[\u0900-\u097F]+/g, (segment) => transliterateWord(segment));
}

/**
 * Split long narration into sentence-bounded chunks so Chromium Web Speech
 * does not truncate or stall after ~15 seconds on continuous utterances.
 */
export function splitSpeechChunks(text: string, maxLen = 175): string[] {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return [];

  const rawSentences = normalized
    .split(/(?<=[.!?।])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const chunks: string[] = [];
  let buffer = "";
  for (const sentence of rawSentences) {
    if (sentence.length > maxLen) {
      if (buffer) {
        chunks.push(buffer);
        buffer = "";
      }
      const subParts = sentence.split(/,\s+/);
      let subBuf = "";
      for (const part of subParts) {
        if (!subBuf) {
          subBuf = part;
        } else if (subBuf.length + part.length + 2 <= maxLen) {
          subBuf += `, ${part}`;
        } else {
          chunks.push(subBuf);
          subBuf = part;
        }
      }
      if (subBuf) chunks.push(subBuf);
      continue;
    }
    if (!buffer) {
      buffer = sentence;
    } else if (buffer.length + sentence.length + 1 <= maxLen) {
      buffer += ` ${sentence}`;
    } else {
      chunks.push(buffer);
      buffer = sentence;
    }
  }
  if (buffer) chunks.push(buffer);
  return chunks;
}
