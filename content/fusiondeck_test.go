package content

import (
	"encoding/json"
	"slices"
	"testing"

	"duelistRoses/db"
)

// Fusion monsters go in the fusion deck, never the 40 cards; the starters,
// built before the fusion deck existed, are converted as they load.
func TestFusionDeck(t *testing.T) {
	catalog, starters, err := embeddedCatalog()
	if err != nil {
		t.Fatal(err)
	}
	const bSkull, summonedSkull, redEyes = 9, 294, 7 // B. Skull Dragon = Summoned Skull + Red-Eyes B. Dragon
	if !catalog.IsFusionCard(bSkull) || catalog.IsFusionCard(summonedSkull) {
		t.Fatalf("B. Skull Dragon should be a fusion card, Summoned Skull not")
	}

	for _, d := range starters {
		for _, n := range d.Cards {
			if catalog.IsFusionCard(n) {
				t.Errorf("starter %s still holds %s in its main deck", d.Name, catalog.Card(n).Name)
			}
		}
		if len(d.Cards) != DeckSize || len(d.Fusions) > MaxFusionDeck {
			t.Errorf("starter %s: %d cards, %d fusions", d.Name, len(d.Cards), len(d.Fusions))
		}
		if p := CheckDeck(catalog, d.Name, d.LeaderNum, d.Cards, d.Fusions); p != "" {
			t.Errorf("starter %s: %s", d.Name, p)
		}
	}
	peak := starters[slices.IndexFunc(starters, func(d Deck) bool { return d.ID == "starter-dragons-of-the-peak" })]
	if !slices.Contains(peak.Fusions, bSkull) {
		t.Errorf("Dragons of the Peak should have B. Skull Dragon in its fusion deck: %v", peak.Fusions)
	}
	if !slices.Contains(peak.Cards, summonedSkull) || !slices.Contains(peak.Cards, redEyes) {
		t.Errorf("Dragons of the Peak should hold B. Skull Dragon's materials: %v", peak.Cards)
	}

	// The checks a save runs.
	good := starters[0]
	withFusion := slices.Clone(good.Cards)
	withFusion[0] = bSkull
	if CheckDeck(catalog, "x", good.LeaderNum, withFusion, nil) == "" {
		t.Error("a fusion monster in the main deck was accepted")
	}
	if CheckDeck(catalog, "x", good.LeaderNum, good.Cards, []int{summonedSkull}) == "" {
		t.Error("a non-fusion card in the fusion deck was accepted")
	}
	if CheckDeck(catalog, "x", good.LeaderNum, good.Cards, []int{bSkull, bSkull}) == "" {
		t.Error("two copies of a fusion were accepted")
	}

	// Converting: B. Skull Dragon moves out, its materials come in, the deck stays at 40.
	old := slices.Clone(good.Cards)
	old[0], old[1] = bSkull, bSkull
	cards, fusions := catalog.ConvertDeck(old, nil)
	if len(cards) != DeckSize || slices.Contains(cards, bSkull) || !slices.Contains(fusions, bSkull) {
		t.Fatalf("converted: %d cards, B. Skull in main %v, fusions %v", len(cards), slices.Contains(cards, bSkull), fusions)
	}
	if !slices.Contains(catalog.Makeable(cards), bSkull) {
		t.Error("the converted deck cannot make B. Skull Dragon")
	}
	if p := CheckDeck(catalog, "x", good.LeaderNum, cards, fusions); p != "" {
		t.Errorf("converted deck rejected: %s", p)
	}
	// Converting again changes nothing, and an emptied fusion deck stays empty.
	again, fusionsAgain := catalog.ConvertDeck(cards, fusions)
	if !slices.Equal(again, cards) || !slices.Equal(fusionsAgain, fusions) {
		t.Error("converting twice changed the deck")
	}
	if _, f := catalog.ConvertDeck(cards, []int{}); len(f) != 0 {
		t.Errorf("an empty fusion deck was refilled: %v", f)
	}
}

// Saved decks from before the fusion deck (NULL fusions) are converted once;
// a fusion deck the player emptied afterwards stays empty.
func TestConvertSavedDecks(t *testing.T) {
	catalog, starters, err := embeddedCatalog()
	if err != nil {
		t.Fatal(err)
	}
	database := db.OpenTemp(t)
	s := &store{db: database}
	old := slices.Clone(starters[0].Cards)
	old[0] = 9 // B. Skull Dragon
	if _, err := database.Exec(`INSERT INTO decks (id, owner_id, owner_name, name, leader_num, cards, updated_at) VALUES ('d1', 'u', 'U', 'Old', ?, ?, '2026-01-01T00:00:00Z')`,
		starters[0].LeaderNum, mustJSON(old)); err != nil {
		t.Fatal(err)
	}
	if n, err := s.convertFusionDecks(catalog); err != nil || n != 1 {
		t.Fatalf("converted %d, %v", n, err)
	}
	d, _ := s.deck("d1")
	if slices.Contains(d.Cards, 9) || !slices.Contains(d.Fusions, 9) || len(d.Cards) != DeckSize {
		t.Fatalf("after converting: cards %v, fusions %v", d.Cards, d.Fusions)
	}
	if n, _ := s.convertFusionDecks(catalog); n != 0 {
		t.Errorf("converted again: %d", n)
	}
	d.Fusions = []int{}
	if err := writeDeck(database, d, false); err != nil {
		t.Fatal(err)
	}
	if n, _ := s.convertFusionDecks(catalog); n != 0 {
		t.Errorf("an emptied fusion deck was refilled")
	}
}

func mustJSON(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}

// Every fusion monster has a recipe, so every one can go in a fusion deck,
// and each card's own materials fuse into it.
func TestEveryFusionHasARecipe(t *testing.T) {
	catalog, _, err := embeddedCatalog()
	if err != nil {
		t.Fatal(err)
	}
	if catalog.IsFusionCard(2) || catalog.Frame(catalog.Card(2)) != "ritual" {
		t.Error("Blue-Eyes Ultimate Dragon is a ritual monster, not a fusion")
	}
	for _, d := range catalog.Defs() {
		if d.Fusion && !catalog.IsFusionCard(d.Num) {
			t.Errorf("%s (#%d) is a fusion monster no recipe makes", d.Name, d.Num)
		}
	}
	for _, pair := range [][3]int{
		{22, 33, 3},     // Winged Dragon #1 + Fairy Dragon -> Kaiser Dragon
		{651, 26, 8},    // Firegrass + Petit Dragon -> Darkfire Dragon
		{35, 62, 63},    // Mystical Elf + Curtain of the Dark Ones -> Kamionwizard
		{313, 318, 75},  // Tainted Wisdom + Ancient Brain -> Skull Knight
		{170, 171, 157}, // M-Warrior #1 + #2 -> Karbonala Warrior
		{201, 203, 199}, // Queen's Double + Hibikime -> Empress Judge
		{588, 475, 473}, // Sea Kamen + Amazon of the Seas -> Man-eating Black Shark
		{73, 609, 563},  // Mystic Lamp + Hyosube -> Roaring Ocean Snake
		{117, 272, 301}, // Phantom Ghost + Harpie Lady (a Winged Beast) -> Barox
		{443, 617, 441}, // Trakadon + Hinotama Soul (a Pyro) -> Pragtical
	} {
		a, b := catalog.Card(pair[0]), catalog.Card(pair[1])
		got := catalog.Fuse(a, b)
		if got == nil || got.Num != pair[2] {
			t.Errorf("%s + %s: got %v, want %s", a.Name, b.Name, got, catalog.Card(pair[2]).Name)
		}
	}
}
