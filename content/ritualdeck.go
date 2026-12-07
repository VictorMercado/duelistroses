package content

import (
	"strings"

	"duelistRoses/game/engine"
)

// Ritual is one ritual spell in a deck and what it brings: the monster it
// summons (from outside the deck, onto the ritual card's square) and the
// monsters it sacrifices. Rituals take no section of their own in a saved
// deck: they follow from the ritual spells among its 40 cards.
type Ritual struct {
	Spell    *engine.CardDef
	Summon   *engine.CardDef
	Tributes []engine.Tribute
	// Met is whether the deck's own monsters can meet every requirement,
	// one distinct card each (copies count separately).
	Met bool
}

// RitualOf is what a ritual spell summons and sacrifices, or nil when the
// card is not a ritual or its recipe is missing.
func (c *Catalog) RitualOf(num int) *Ritual {
	def := c.cards[num]
	if def == nil || def.Kind != engine.KindRitual || def.Effect == nil || def.Effect.Summon == nil {
		return nil
	}
	summon := c.cards[*def.Effect.Summon]
	if summon == nil {
		return nil
	}
	return &Ritual{Spell: def, Summon: summon, Tributes: def.Effect.Tributes}
}

// Rituals lists the rituals among a main deck's cards, once per ritual spell
// (in deck order), each marked with whether the deck holds its tributes.
func (c *Catalog) Rituals(cards []int) []Ritual {
	var out []Ritual
	seen := map[int]bool{}
	for _, n := range cards {
		if seen[n] {
			continue
		}
		seen[n] = true
		if r := c.RitualOf(n); r != nil {
			r.Met = c.tributesMet(r.Tributes, cards)
			out = append(out, *r)
		}
	}
	return out
}

// tributesMet is whether distinct cards of the deck meet every requirement.
func (c *Catalog) tributesMet(tributes []engine.Tribute, cards []int) bool {
	used := make([]bool, len(cards))
	var try func(i int) bool
	try = func(i int) bool {
		if i == len(tributes) {
			return true
		}
		for j, n := range cards {
			if !used[j] && c.cards[n] != nil && tributes[i].Accepts(c.cards[n]) {
				used[j] = true
				if try(i + 1) {
					return true
				}
				used[j] = false
			}
		}
		return false
	}
	return try(0)
}

// TributeList is a ritual's requirements in words: "Dark Magician, a monster with ATK 1500 or less, ...".
func TributeList(tributes []engine.Tribute) string {
	parts := make([]string, len(tributes))
	for i, t := range tributes {
		parts[i] = strings.TrimPrefix(t.String(), "a ")
	}
	return strings.Join(parts, " + ")
}
