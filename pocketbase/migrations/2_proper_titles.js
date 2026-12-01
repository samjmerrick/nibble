/// <reference path="../pb_data/types.d.ts" />
// Puts the titles of recipes saved before this into proper case. The rule is a copy of properTitle in
// server/recipe.js: the platform copies this file alone, so it can't import it. Only the title is changed.
migrate(
  (app) => {
    // Proper case for titles. Joining words stay lower case unless they start the title.
    const JOINING = ["a", "an", "and", "as", "at", "but", "by", "for", "from", "in", "into", "n", "nor", "of", "on", "or", "per", "the", "to", "via", "vs", "with"];
    // Capitalised even when the whole title was typed in one case.
    const ABBREVIATIONS = ["BBQ", "BLT", "KFC", "NYC", "UK", "USA", "XO"];
    function properTitle(title) {
      const text = String(title).trim();
      // With no lower case at all, the capitals say nothing about which words are abbreviations.
      const shouting = text === text.toUpperCase();
      let first = true;
      return (shouting ? text.toLowerCase() : text).replace(/[^\s\-\/]+/g, (word) => {
        const starts = first;
        first = false;
        const bare = word.replace(/^[("'‘“\[]+|[)"'’”\],.:;!?]+$/g, "");
        const abbreviation = ABBREVIATIONS.filter((a) => a === bare.toUpperCase())[0];
        if (abbreviation) return word.replace(bare, abbreviation);
        if (!starts && JOINING.indexOf(bare.toLowerCase()) >= 0) return word.toLowerCase();
        // Quantities such as "100g" or "2nd" have no first letter to raise.
        const at = word.split("").findIndex((c) => /[0-9]/.test(c) || c.toLowerCase() !== c.toUpperCase());
        // A capital further in (McVitie's, PB) was typed on purpose.
        if (at < 0 || /[0-9]/.test(word[at]) || word.slice(at + 1) !== word.slice(at + 1).toLowerCase()) return word;
        return word.slice(0, at) + word[at].toUpperCase() + word.slice(at + 1);
      });
    }

    for (const record of app.findAllRecords("nibble_recipes")) {
      const title = record.getString("title");
      const proper = properTitle(title);
      if (proper === title) continue;
      record.set("title", proper);
      app.save(record);
    }
  },
  // The earlier capitals aren't kept, so there is nothing to put back.
  () => {},
);
