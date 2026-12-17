package content

import (
	"strings"
	"testing"
)

// A monster whose text says it does something when flipped face-up carries
// an ability that fires on the flip. Without one, its flip silently does
// nothing (Genin went out that way). Text about surviving turns face-up
// after a flip is a "turn" ability, not a flip one, and a God's text about
// enemies being flipped near it is about their flip, not its own.
func TestEveryFlipMonsterHasAFlipAbility(t *testing.T) {
	catalog, _, err := embeddedCatalog()
	if err != nil {
		t.Fatal(err)
	}
	for num := 0; num < 2000; num++ {
		def := catalog.Card(num)
		if def == nil || !def.IsMonster() || def.IsGod() {
			continue
		}
		text := strings.ToLower(def.Text)
		if !strings.Contains(text, "flipped") || strings.Contains(text, "surviv") {
			continue
		}
		found := def.Effect != nil && def.Effect.Op == "flipBoostMachines"
		for _, e := range def.Abilities {
			found = found || e.On == "flip" || e.On == "battleFlip" || e.Op == "flipBoostMachines"
		}
		if !found {
			t.Errorf("%d %s: text mentions a flip but no ability fires on it", num, def.Name)
		}
	}
}
