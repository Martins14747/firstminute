export function normalizeFirstMinuteInput(text: string): string {
  let normalized = String(text || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

  const replacements: Array<[RegExp, string]> = [
    [/\bblood\s+dey\s+pour(?:ing)?\b/g, "blood is pouring"],
    [/\bblood\s+dey\s+flow(?:ing)?\b/g, "bleeding"],
    [/\bno\s+dey\s+breathe\b/g, "not breathing"],
    [/\bno\s+fit\s+breathe\b/g, "cannot breathe"],
    [/\bno\s+dey\s+respond\b/g, "not responding"],
    [/\b(?:e|he|she)\s+dey\s+shake\b/g, "seizure convulsing"],
    [/\bhot\s+water\s+pour(?:ed)?\b/g, "hot water burn"],
    [/\bmy\s+leg\s+don\s+break\b/g, "my leg broken fracture"],
    [/\bstruck\s+(his|her|their)\s+head\b/g, "hit head injury"],
    [/\bounje\s+stuck(?:\s+for)?\s+throat\b/g, "food stuck in throat"],
    [/\bko\s+n\s+mi\b/g, "not breathing"],
    [/\bko\s+le\s+simi\b/g, "cannot breathe"],
    [/\bko\s+le\s+soro\b/g, "cannot speak"],
    [/\bko\s+dahun\b/g, "not responding"],
    [/\bo\s+ti\s+daku\b/g, "unconscious"],
    [/\beje\s+n\s+san\b/g, "blood bleeding"],
    [/\bo\s+ti\s+ge\b/g, "cut"],
    [/\bomi\s+gbigbona\b/g, "hot water"],
    [/\bo\s+jo\b/g, "burn"],
    [/\bejo\s+bu\b/g, "snake bite"],
    [/\begungun\s+apa\s+re\s+ti\s+fo\b/g, "broken bone arm fracture"],
    [/\bo\s+subu\s+o\s+si\s+lu\s+ori\b/g, "fell and hit head"],
    [/\bara\s+re\s+n\s+wariri\b/g, "seizure convulsing"],
    [/\bo\s+mu\s+pesticide\b/g, "swallowed pesticide"],
    [/\boju\s+re\s+swelling\b/g, "face swelling"],
    [/\bcollasped\b/g, "collapsed"],
    [/\bcollaped\b/g, "collapsed"],
    [/\bbrething\b/g, "breathing"],
    [/\bchocking\b/g, "choking"],
    [/\bbleding\b/g, "bleeding"],
    [/\bbleedin\b/g, "bleeding"],
    [/\bboilin\b/g, "boiling"],
    [/\bpainfull\b/g, "painful"],
    [/\bswa+l+owed\b/g, "swallowed"],
    [/\bsiezure\b/g, "seizure"],
    [/\bankell\b/g, "ankle"],
    [/\binjry\b/g, "injury"],
    [/\bvomitting\b/g, "vomiting"],
    [/\bclosin\b/g, "closing"],
    [/\bpikin\b/g, "child"],
  ];

  for (const [pattern, replacement] of replacements) {
    normalized = normalized.replace(pattern, replacement);
  }
  return normalized;
}
