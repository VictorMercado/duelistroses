-- Fusion recipes for the fusion monsters no recipe made, so each can go in
-- a fusion deck (see content/fusiondeck.go). Each uses the card's own
-- materials, like B. Skull Dragon and Dark Paladin. Recipes are tried in
-- order and the first match wins, so the named ones go ahead of every
-- type-pair recipe. Two cards name a material the catalog lacks (Dark Bat,
-- Flame Viper): those take its type instead, weaker than the result, as the
-- type-pair recipes do, and go last so no pair that fuses today changes.
-- A fresh database is seeded from fusions.json after migrations run, so
-- these rows are only added to a catalog that is already there (card 0).

-- Blue-Eyes Ultimate Dragon is a ritual monster (the Ultimate Dragon ritual,
-- three Blue-Eyes White Dragons), not a fusion: off the fusion frame and out
-- of fusion decks.
UPDATE cards SET data = json_remove(data, '$.fusion') WHERE num = 2;

-- Charubin the Fire Knight = Monster Egg + Hinotama Soul
INSERT INTO fusions (position, data) SELECT (SELECT MIN(position) - 1 FROM fusions), '{"a":{"nums":[167]},"b":{"nums":[617]},"result":615}'
WHERE EXISTS (SELECT 1 FROM cards WHERE num = 0)
  AND NOT EXISTS (SELECT 1 FROM fusions WHERE json_extract(data, '$.result') = 615);

-- Roaring Ocean Snake = Mystic Lamp + Hyosube
INSERT INTO fusions (position, data) SELECT (SELECT MIN(position) - 1 FROM fusions), '{"a":{"nums":[73]},"b":{"nums":[609]},"result":563}'
WHERE EXISTS (SELECT 1 FROM cards WHERE num = 0)
  AND NOT EXISTS (SELECT 1 FROM fusions WHERE json_extract(data, '$.result') = 563);

-- Labyrinth Tank = Giga-tech Wolf + Cannon Soldier
INSERT INTO fusions (position, data) SELECT (SELECT MIN(position) - 1 FROM fusions), '{"a":{"nums":[517]},"b":{"nums":[498]},"result":486}'
WHERE EXISTS (SELECT 1 FROM cards WHERE num = 0)
  AND NOT EXISTS (SELECT 1 FROM fusions WHERE json_extract(data, '$.result') = 486);

-- Man-eating Black Shark = Sea Kamen + Gruesome Goo or Amazon of the Seas
INSERT INTO fusions (position, data) SELECT (SELECT MIN(position) - 1 FROM fusions), '{"a":{"nums":[588]},"b":{"nums":[608,475]},"result":473}'
WHERE EXISTS (SELECT 1 FROM cards WHERE num = 0)
  AND NOT EXISTS (SELECT 1 FROM fusions WHERE json_extract(data, '$.result') = 473);

-- Deepsea Shark = Bottom Dweller + Tongyo
INSERT INTO fusions (position, data) SELECT (SELECT MIN(position) - 1 FROM fusions), '{"a":{"nums":[465]},"b":{"nums":[470]},"result":464}'
WHERE EXISTS (SELECT 1 FROM cards WHERE num = 0)
  AND NOT EXISTS (SELECT 1 FROM fusions WHERE json_extract(data, '$.result') = 464);

-- Kwagar Hercules = Kuwagata α + Hercules Beetle
INSERT INTO fusions (position, data) SELECT (SELECT MIN(position) - 1 FROM fusions), '{"a":{"nums":[414]},"b":{"nums":[398]},"result":419}'
WHERE EXISTS (SELECT 1 FROM cards WHERE num = 0)
  AND NOT EXISTS (SELECT 1 FROM fusions WHERE json_extract(data, '$.result') = 419);

-- Bickuribox = Crass Clown + Dream Clown
INSERT INTO fusions (position, data) SELECT (SELECT MIN(position) - 1 FROM fusions), '{"a":{"nums":[304]},"b":{"nums":[164]},"result":341}'
WHERE EXISTS (SELECT 1 FROM cards WHERE num = 0)
  AND NOT EXISTS (SELECT 1 FROM fusions WHERE json_extract(data, '$.result') = 341);

-- Skullbird = Takuhee + Temple of Skulls
INSERT INTO fusions (position, data) SELECT (SELECT MIN(position) - 1 FROM fusions), '{"a":{"nums":[288]},"b":{"nums":[113]},"result":284}'
WHERE EXISTS (SELECT 1 FROM cards WHERE num = 0)
  AND NOT EXISTS (SELECT 1 FROM fusions WHERE json_extract(data, '$.result') = 284);

-- Fusionist = Petit Angel + Mystical Sheep #2
INSERT INTO fusions (position, data) SELECT (SELECT MIN(position) - 1 FROM fusions), '{"a":{"nums":[376]},"b":{"nums":[247]},"result":240}'
WHERE EXISTS (SELECT 1 FROM cards WHERE num = 0)
  AND NOT EXISTS (SELECT 1 FROM fusions WHERE json_extract(data, '$.result') = 240);

-- Warrior of Tradition = Sonic Maid + Beautiful Headhuntress
INSERT INTO fusions (position, data) SELECT (SELECT MIN(position) - 1 FROM fusions), '{"a":{"nums":[186]},"b":{"nums":[180]},"result":200}'
WHERE EXISTS (SELECT 1 FROM cards WHERE num = 0)
  AND NOT EXISTS (SELECT 1 FROM fusions WHERE json_extract(data, '$.result') = 200);

-- Empress Judge = Queen's Double + Hibikime
INSERT INTO fusions (position, data) SELECT (SELECT MIN(position) - 1 FROM fusions), '{"a":{"nums":[201]},"b":{"nums":[203]},"result":199}'
WHERE EXISTS (SELECT 1 FROM cards WHERE num = 0)
  AND NOT EXISTS (SELECT 1 FROM fusions WHERE json_extract(data, '$.result') = 199);

-- Karbonala Warrior = M-Warrior #1 + M-Warrior #2
INSERT INTO fusions (position, data) SELECT (SELECT MIN(position) - 1 FROM fusions), '{"a":{"nums":[170]},"b":{"nums":[171]},"result":157}'
WHERE EXISTS (SELECT 1 FROM cards WHERE num = 0)
  AND NOT EXISTS (SELECT 1 FROM fusions WHERE json_extract(data, '$.result') = 157);

-- Giltia the D. Knight = Guardian of the Labyrinth + Protector of the Throne
INSERT INTO fusions (position, data) SELECT (SELECT MIN(position) - 1 FROM fusions), '{"a":{"nums":[182]},"b":{"nums":[184]},"result":134}'
WHERE EXISTS (SELECT 1 FROM cards WHERE num = 0)
  AND NOT EXISTS (SELECT 1 FROM fusions WHERE json_extract(data, '$.result') = 134);

-- Flame Ghost = Skull Servant + Dissolverock
INSERT INTO fusions (position, data) SELECT (SELECT MIN(position) - 1 FROM fusions), '{"a":{"nums":[102]},"b":{"nums":[629]},"result":118}'
WHERE EXISTS (SELECT 1 FROM cards WHERE num = 0)
  AND NOT EXISTS (SELECT 1 FROM fusions WHERE json_extract(data, '$.result') = 118);

-- Skull Knight = Tainted Wisdom + Ancient Brain
INSERT INTO fusions (position, data) SELECT (SELECT MIN(position) - 1 FROM fusions), '{"a":{"nums":[313]},"b":{"nums":[318]},"result":75}'
WHERE EXISTS (SELECT 1 FROM cards WHERE num = 0)
  AND NOT EXISTS (SELECT 1 FROM fusions WHERE json_extract(data, '$.result') = 75);

-- Kamionwizard = Mystical Elf + Curtain of the Dark Ones
INSERT INTO fusions (position, data) SELECT (SELECT MIN(position) - 1 FROM fusions), '{"a":{"nums":[35]},"b":{"nums":[62]},"result":63}'
WHERE EXISTS (SELECT 1 FROM cards WHERE num = 0)
  AND NOT EXISTS (SELECT 1 FROM fusions WHERE json_extract(data, '$.result') = 63);

-- Darkfire Dragon = Firegrass + Petit Dragon
INSERT INTO fusions (position, data) SELECT (SELECT MIN(position) - 1 FROM fusions), '{"a":{"nums":[651]},"b":{"nums":[26]},"result":8}'
WHERE EXISTS (SELECT 1 FROM cards WHERE num = 0)
  AND NOT EXISTS (SELECT 1 FROM fusions WHERE json_extract(data, '$.result') = 8);

-- Kaiser Dragon = Winged Dragon, Guardian of the Fortress #1 + Fairy Dragon
INSERT INTO fusions (position, data) SELECT (SELECT MIN(position) - 1 FROM fusions), '{"a":{"nums":[22]},"b":{"nums":[33]},"result":3}'
WHERE EXISTS (SELECT 1 FROM cards WHERE num = 0)
  AND NOT EXISTS (SELECT 1 FROM fusions WHERE json_extract(data, '$.result') = 3);

-- Barox = Phantom Ghost + Winged Beast
INSERT INTO fusions (position, data) SELECT (SELECT MAX(position) + 1 FROM fusions), '{"a":{"nums":[117]},"b":{"nums":[268,270,271,272,276,278,282,286,289]},"result":301,"rule":"\"Phantom Ghost\" + Winged Beast"}'
WHERE EXISTS (SELECT 1 FROM cards WHERE num = 0)
  AND NOT EXISTS (SELECT 1 FROM fusions WHERE json_extract(data, '$.result') = 301);

-- Pragtical = Trakadon + Pyro
INSERT INTO fusions (position, data) SELECT (SELECT MAX(position) + 1 FROM fusions), '{"a":{"nums":[443]},"b":{"nums":[613,614,616,617,618,621,622,623]},"result":441,"rule":"\"Trakadon\" + Pyro"}'
WHERE EXISTS (SELECT 1 FROM cards WHERE num = 0)
  AND NOT EXISTS (SELECT 1 FROM fusions WHERE json_extract(data, '$.result') = 441);
