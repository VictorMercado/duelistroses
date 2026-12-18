package content

import (
	"slices"
	"sort"

	"duelistRoses/game/engine"
)

// MaxFusionDeck is how many fusion monsters a fusion deck holds. The fusion
// deck sits apart from the 40 cards: it lists the fusions the deck is built
// to make, and never takes a slot.
const MaxFusionDeck = 15

// IsFusionCard says whether a card belongs in the fusion deck rather than the
// main deck: a fusion monster that some recipe makes. A fusion-framed card no
// recipe makes could never be had from the fusion deck, so it stays a main
// deck card.
func (c *Catalog) IsFusionCard(num int) bool {
	def := c.cards[num]
	return def != nil && def.Fusion && c.made[num]
}

// IsRitualMonster says whether a monster is summoned by a ritual card. Like
// a fusion monster, it never goes in the main deck: the only way onto the
// field is performing its ritual. (It may still lead a deck.)
func (c *Catalog) IsRitualMonster(num int) bool {
	return c.ritualMade[num]
}

// fuseResults is what every pair of cards in the deck fuses into: the
// result each pair gives (the first recipe that matches, as in a duel).
func (c *Catalog) fuseResults(cards []int) map[int]bool {
	copies := map[int]int{}
	for _, n := range cards {
		copies[n]++
	}
	set := make([]int, 0, len(copies))
	for n := range copies {
		set = append(set, n)
	}
	slices.Sort(set)
	out := map[int]bool{}
	for i, x := range set {
		for _, y := range set[i:] {
			if x == y && copies[x] < 2 {
				continue
			}
			a, b := c.cards[x], c.cards[y]
			if a == nil || b == nil {
				continue
			}
			if r := c.Fuse(a, b); r != nil {
				out[r.Num] = true
			}
		}
	}
	return out
}

// Makeable lists the fusion monsters (see IsFusionCard) the main deck's cards
// can fuse into, strongest first.
func (c *Catalog) Makeable(cards []int) []int {
	var out []int
	for n := range c.fuseResults(cards) {
		if c.IsFusionCard(n) {
			out = append(out, n)
		}
	}
	c.strongestFirst(out)
	return out
}

func (c *Catalog) strongestFirst(nums []int) {
	sort.Slice(nums, func(i, j int) bool {
		a, b := c.cards[nums[i]], c.cards[nums[j]]
		if a.Atk != b.Atk {
			return a.Atk > b.Atk
		}
		return a.Num < b.Num
	})
}

// FillFusions adds the fusions the main deck can make to the fusion deck,
// strongest first, until it is full.
func (c *Catalog) FillFusions(cards, fusions []int) []int {
	out := append([]int{}, fusions...)
	for _, n := range c.Makeable(cards) {
		if len(out) >= MaxFusionDeck {
			break
		}
		if !slices.Contains(out, n) {
			out = append(out, n)
		}
	}
	return out
}

// materialOK is whether a card may go into a main deck as a fusion material.
func (c *Catalog) materialOK(def *engine.CardDef, copies map[int]int) bool {
	return def != nil && !def.Locked && !def.IsGod() && !c.IsFusionCard(def.Num) && copies[def.Num] < MaxCopies
}

// byCost is every card, cheapest first (then by number): the order materials
// are offered in when nothing in the deck already fits.
func (c *Catalog) byCost() []*engine.CardDef {
	defs := c.Defs()
	sort.SliceStable(defs, func(i, j int) bool {
		if defs[i].DeckCost != defs[j].DeckCost {
			return defs[i].DeckCost < defs[j].DeckCost
		}
		return defs[i].Num < defs[j].Num
	})
	return defs
}

// materialsFor picks the cards to add to a main deck so it can make the
// fusion: none when it already can, else the pair needing the fewest new
// cards, cheapest first, preferring cards the deck already holds.
func (c *Catalog) materialsFor(cards []int, fusion int) []int {
	if c.fuseResults(cards)[fusion] {
		return nil
	}
	copies := map[int]int{}
	for _, n := range cards {
		copies[n]++
	}
	defs := c.byCost()
	var best []int
	bestCost := 0
	for i := range c.recipes {
		r := &c.recipes[i]
		if r.Result != fusion {
			continue
		}
		// Each side's candidates: cards already in the deck first, then the cheapest others.
		side := func(m *matcher) []*engine.CardDef {
			var have, other []*engine.CardDef
			for _, d := range defs {
				if !m.accepts(d) || c.IsFusionCard(d.Num) || d.Locked || d.IsGod() {
					continue
				}
				if copies[d.Num] > 0 {
					have = append(have, d)
				} else if len(other) < 24 && c.materialOK(d, copies) {
					other = append(other, d)
				}
			}
			return append(have, other...)
		}
		// The cards a pair needs added: nil and false when it would break the copy limit.
		needs := func(a, b *engine.CardDef) ([]int, bool) {
			var add []int
			used := map[int]int{}
			for _, d := range []*engine.CardDef{a, b} {
				if copies[d.Num]-used[d.Num] > 0 {
					used[d.Num]++
					continue
				}
				if copies[d.Num]+countOf(add, d.Num) >= MaxCopies {
					return nil, false
				}
				add = append(add, d.Num)
			}
			return add, true
		}
		bs := side(&r.B)
		for _, a := range side(&r.A) {
			for _, b := range bs {
				add, ok := needs(a, b)
				if !ok {
					continue
				}
				if made := c.Fuse(a, b); made == nil || made.Num != fusion {
					continue
				}
				if cost := c.DeckCost(add); best == nil || len(add) < len(best) || (len(add) == len(best) && cost < bestCost) {
					best, bestCost = add, cost
				}
			}
		}
	}
	return best
}

func countOf(list []int, n int) int {
	k := 0
	for _, x := range list {
		if x == n {
			k++
		}
	}
	return k
}

// ConvertDeck moves fusion monsters out of a main deck into its fusion deck,
// as decks were built before the fusion deck existed. Each slot freed goes to
// a material of the fusions moved (cheapest, never past 3 copies), then the
// fusion deck is topped up with whatever else the deck can make. A deck with
// no fusion monsters in it comes back as it was, apart from that top-up when
// it has no fusion deck at all (nil: saved before there was one).
func (c *Catalog) ConvertDeck(cards, fusions []int) ([]int, []int) {
	var main, moved []int
	out := slices.Clone(fusions)
	for _, n := range cards {
		if c.IsFusionCard(n) {
			moved = append(moved, n)
			if !slices.Contains(out, n) {
				out = append(out, n)
			}
			continue
		}
		main = append(main, n)
	}
	if len(moved) == 0 {
		if fusions == nil {
			return cards, c.FillFusions(main, nil)
		}
		return cards, out
	}
	free := len(moved)
	// First what each fusion moved needs, so the deck can still make it.
	for _, f := range uniqInts(moved) {
		for _, n := range c.materialsFor(main, f) {
			if free == 0 {
				break
			}
			main = append(main, n)
			free--
		}
	}
	// Then more copies of those materials, and failing that of the cheapest cards in the deck.
	if free > 0 {
		var materials []int
		for _, f := range uniqInts(moved) {
			for i := range c.recipes {
				r := &c.recipes[i]
				if r.Result != f {
					continue
				}
				for _, n := range uniqInts(main) {
					if d := c.cards[n]; d != nil && (r.A.accepts(d) || r.B.accepts(d)) && !slices.Contains(materials, n) {
						materials = append(materials, n)
					}
				}
			}
		}
		rest := uniqInts(main)
		sort.SliceStable(rest, func(i, j int) bool { return c.cards[rest[i]].DeckCost < c.cards[rest[j]].DeckCost })
		for _, pool := range [][]int{materials, rest} {
			for added := true; free > 0 && added; {
				added = false
				for _, n := range pool {
					if free == 0 {
						break
					}
					if countOf(main, n) < MaxCopies {
						main = append(main, n)
						free--
						added = true
					}
				}
			}
		}
	}
	// Last resort (a deck of nothing but fusions): the cheapest cards there are.
	for _, d := range c.byCost() {
		if free == 0 {
			break
		}
		copies := map[int]int{d.Num: countOf(main, d.Num)}
		for c.materialOK(d, copies) && free > 0 {
			main = append(main, d.Num)
			copies[d.Num]++
			free--
		}
	}
	slices.Sort(main)
	return main, c.FillFusions(main, out)
}

func uniqInts(list []int) []int {
	seen := map[int]bool{}
	var out []int
	for _, n := range list {
		if !seen[n] {
			seen[n] = true
			out = append(out, n)
		}
	}
	return out
}
