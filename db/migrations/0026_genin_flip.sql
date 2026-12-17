-- Genin (41) says it spellbinds its opponent for 1 turn when flipped face-up
-- in battle, but it was never given the ability, so its flip did nothing.

UPDATE cards SET data = json_set(data, '$.abilities', json('[{"op":"spellbindFoe","on":"battleFlip","turns":1}]')) WHERE num = 41 AND json_extract(data, '$.abilities') IS NULL;
