-- The fusion deck: the fusion monsters a deck is built to make, apart from
-- its 40 cards. NULL marks a deck saved before it existed: the content
-- service converts those once at start (content.Catalog.ConvertDeck), moving
-- fusion monsters out of the main deck and filling the fusion deck.
ALTER TABLE decks ADD COLUMN fusions TEXT;
