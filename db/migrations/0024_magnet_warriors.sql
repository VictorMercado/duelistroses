-- The Magnet Warriors: Alpha (909), Beta (910) and Gamma (911), normal
-- Rock monsters, and their combination Valkyrion the Magna Warrior (912), a
-- fusion. Fusions here merge two cards at a time, so any two different
-- Magnet Warriors make Valkyrion. When destroyed in battle it splits back
-- into the two it was fused from (op unfuse: those still in the graveyard
-- come back face-down), after its own "tribute to summon the three" effect.
-- A fresh database is seeded from cards.json and fusions.json after
-- migrations run, so these rows are only added to a catalog that is already
-- there (card 0 exists).

INSERT OR IGNORE INTO cards (num, data, updated_at, updated_by) SELECT 909, '{"num":909,"name":"Alpha The Magnet Warrior","kind":"monster","deckCost":29,"type":"rock","attribute":"earth","level":4,"atk":1400,"def":1700,"implemented":true,"flavor":"Alpha, Beta, and Gamma meld as one to form a powerful monster.","image":"cards/909.png","mask":"cards/909_Mask.png","custom":true}', strftime('%Y-%m-%dT%H:%M:%SZ','now'), 'migration' WHERE EXISTS (SELECT 1 FROM cards WHERE num = 0);
INSERT OR IGNORE INTO cards (num, data, updated_at, updated_by) SELECT 910, '{"num":910,"name":"Beta The Magnet Warrior","kind":"monster","deckCost":31,"type":"rock","attribute":"earth","level":4,"atk":1700,"def":1600,"implemented":true,"flavor":"Alpha, Beta, and Gamma meld as one to form a powerful monster.","image":"cards/910.png","mask":"cards/910_Mask.png","custom":true}', strftime('%Y-%m-%dT%H:%M:%SZ','now'), 'migration' WHERE EXISTS (SELECT 1 FROM cards WHERE num = 0);
INSERT OR IGNORE INTO cards (num, data, updated_at, updated_by) SELECT 911, '{"num":911,"name":"Gamma the Magnet Warrior","kind":"monster","deckCost":30,"type":"rock","attribute":"earth","level":4,"atk":1500,"def":1800,"implemented":true,"flavor":"Alpha, Beta, and Gamma meld as one to form a powerful monster.","image":"cards/911.png","mask":"cards/911_Mask.png","custom":true}', strftime('%Y-%m-%dT%H:%M:%SZ','now'), 'migration' WHERE EXISTS (SELECT 1 FROM cards WHERE num = 0);
INSERT OR IGNORE INTO cards (num, data, updated_at, updated_by) SELECT 912, '{"num":912,"name":"Valkyrion the Magna Warrior","kind":"monster","deckCost":64,"type":"rock","attribute":"earth","level":8,"atk":3500,"def":3850,"text":"Fused from two different Magnet Warriors. When this card is destroyed in battle, the Magnet Warriors it was fused from come back from the Graveyard face-down in your Summoning Area.","implemented":true,"fusion":true,"abilities":[{"op":"unfuse","on":"destroyed","faceDown":true}],"image":"cards/912.png","mask":"cards/912_Mask.png","custom":true}', strftime('%Y-%m-%dT%H:%M:%SZ','now'), 'migration' WHERE EXISTS (SELECT 1 FROM cards WHERE num = 0);

-- Named recipes go ahead of every type-pair recipe (the first match wins).
-- Inserted last-first so they keep the order of fusions.json.
INSERT INTO fusions (position, data) SELECT (SELECT MIN(position) FROM fusions) - 1, '{"a":{"nums":[910]},"b":{"nums":[911]},"result":912}'
WHERE EXISTS (SELECT 1 FROM cards WHERE num = 0)
  AND NOT EXISTS (SELECT 1 FROM fusions WHERE data = '{"a":{"nums":[910]},"b":{"nums":[911]},"result":912}');
INSERT INTO fusions (position, data) SELECT (SELECT MIN(position) FROM fusions) - 1, '{"a":{"nums":[909]},"b":{"nums":[910,911]},"result":912}'
WHERE EXISTS (SELECT 1 FROM cards WHERE num = 0)
  AND NOT EXISTS (SELECT 1 FROM fusions WHERE data = '{"a":{"nums":[909]},"b":{"nums":[910,911]},"result":912}');
