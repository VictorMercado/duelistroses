-- Dark Arts plays Dark Magician and Buster Blader, with their fusion Dark
-- Paladin in its fusion deck; Exodia the Forbidden One and a Saggi the Dark
-- Clown make room. Its fusion monsters were already moved out of the 40
-- (Skull Knight, Soul Hunter) with their materials, as content.ConvertDeck
-- does at load. A fresh database is seeded from starter-decks.json, which
-- has the same deck.
UPDATE starter_decks
SET data = json_set(data, '$.cards', json('[35,50,59,60,79,87,90,90,100,100,107,298,298,306,313,315,318,343,343,348,348,361,456,694,694,704,705,712,716,726,762,762,780,782,801,808,809,809,828,907]'), '$.fusions', json('[908,75,345]'))
WHERE id = 'starter-dark-arts';
