-- Valkyrion the Magna Warrior (912) is drawn on the effect template, not the
-- fusion one. It stays a fusion monster (fusion: true): any two Magnet
-- Warriors still make it, and it still goes in the fusion deck.

UPDATE cards SET data = json_set(data, '$.ownFrame', 'effect') WHERE num = 912 AND json_extract(data, '$.ownFrame') IS NULL;
