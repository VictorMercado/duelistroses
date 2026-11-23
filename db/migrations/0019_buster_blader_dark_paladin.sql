-- Buster Blader (907, effect monster) and Dark Paladin (908, fusion monster:
-- Dark Magician + Buster Blader). Their flip boosts count DRAGON monsters
-- (Buster Blader only the enemy's, through the "enemy" side that
-- boostPerField / boostPerGrave now honour); Dark Paladin's noSpells aura
-- stands in for its spell negation. A fresh database is seeded from
-- cards.json and fusions.json after migrations run, so these rows are only
-- added to a catalog that is already there (card 0 exists).

INSERT OR IGNORE INTO cards (num, data, updated_at, updated_by) SELECT 907, '{"num":907,"name":"Buster Blader","kind":"monster","deckCost":47,"type":"warrior","attribute":"earth","level":7,"atk":2600,"def":2300,"text":"When this card is flipped face-up, it is increased by 500 points for every enemy DRAGON monster on the field and in the enemy Graveyard.","implemented":true,"abilities":[{"op":"boostPerField","on":"flip","side":"enemy","types":["dragon"],"amount":500},{"op":"boostPerGrave","on":"flip","side":"enemy","types":["dragon"],"amount":500}],"image":"cards/907.png","mask":"cards/907_Mask.png","custom":true}', strftime('%Y-%m-%dT%H:%M:%SZ','now'), 'migration' WHERE EXISTS (SELECT 1 FROM cards WHERE num = 0);
INSERT OR IGNORE INTO cards (num, data, updated_at, updated_by) SELECT 908, '{"num":908,"name":"Dark Paladin","kind":"monster","deckCost":58,"type":"spellcaster","attribute":"dark","level":8,"atk":2900,"def":2400,"text":"When this card is flipped face-up, it is increased by 500 points for every DRAGON monster on the field and in all Graveyards. While this card is face-up in the defense position, SPELL and ritual cards have no effect.","implemented":true,"fusion":true,"abilities":[{"op":"boostPerField","on":"flip","types":["dragon"],"amount":500},{"op":"boostPerGrave","on":"flip","types":["dragon"],"amount":500},{"op":"noSpells","on":"aura"}],"image":"cards/908.png","mask":"cards/908_Mask.png","custom":true}', strftime('%Y-%m-%dT%H:%M:%SZ','now'), 'migration' WHERE EXISTS (SELECT 1 FROM cards WHERE num = 0);

-- Recipes are tried in order and the first match wins, so the named recipe
-- goes ahead of every type-pair recipe (positions only need to sort).
INSERT INTO fusions (position, data) SELECT (SELECT MIN(position) FROM fusions) - 1, '{"a":{"nums":[60]},"b":{"nums":[907]},"result":908}'
WHERE EXISTS (SELECT 1 FROM cards WHERE num = 0)
  AND NOT EXISTS (SELECT 1 FROM fusions WHERE json_extract(data, '$.result') = 908);
