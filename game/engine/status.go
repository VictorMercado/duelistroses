package engine

import (
	"fmt"
	"strings"
	"unicode"
)

// CardStatus is one thing affecting a card on the board, for the card
// overview a player opens by tapping it. Label is short, for a chip
// ("Spellbound: 2"); Detail says it in full. Kind names what it is
// ("spellbound", "atk", "aura"...), for the icon that will stand for it.
// Tone is "buff" (good for the card's controller), "debuff" (bad for it) or
// "info".
type CardStatus struct {
	Kind   string `json:"kind"`
	Label  string `json:"label"`
	Detail string `json:"detail"`
	Tone   string `json:"tone"`
}

// statusOf lists what is affecting c beyond its printed card: spells holding
// it, power-ups and effects that changed its strength, the auras around it.
// For a card hidden from the viewer only what anyone can see (that it is
// spellbound, borrowed) is said; its strength and abilities stay secret.
func (g *Game) statusOf(c *Card, hidden bool) []CardStatus {
	var out []CardStatus
	add := func(kind, tone, label, detail string) {
		out = append(out, CardStatus{Kind: kind, Label: label, Detail: detail, Tone: tone})
	}

	switch {
	case c.Spellbound < 0:
		add("spellbound", "debuff", "Spellbound: ∞", "Spellbound for good: cannot move, attack or change position")
	case c.Spellbound > 0:
		add("spellbound", "debuff", fmt.Sprintf("Spellbound: %d", c.Spellbound), fmt.Sprintf("Spellbound: sits out %d more turn%s", c.Spellbound, plural(c.Spellbound)))
	default:
		if src := g.binder(c); src != nil {
			add("spellbound", "debuff", "Spellbound: aura", fmt.Sprintf("Spellbound by %s while it stays face up in defense", src.Def.Name))
		}
	}
	if c.Borrowed {
		add("borrowed", "info", "Borrowed", "Taken over this turn: goes back to its owner when the turn ends")
	}
	if c.Shared {
		add("shared", "info", "Shared", "Shared by the team: each of you moves it on your turn")
	}
	if hidden {
		return out
	}

	if c.Def.IsMonster() {
		switch {
		case c.AtkMod != 0 && c.AtkMod == c.DefMod:
			add("mod", tone(c.AtkMod), "ATK/DEF "+signed(c.AtkMod), signed(c.AtkMod)+" ATK/DEF from power-ups and effects")
		default:
			if c.AtkMod != 0 {
				add("atk", tone(c.AtkMod), "ATK "+signed(c.AtkMod), signed(c.AtkMod)+" ATK from power-ups and effects")
			}
			if c.DefMod != 0 {
				add("def", tone(c.DefMod), "DEF "+signed(c.DefMod), signed(c.DefMod)+" DEF from power-ups and effects")
			}
		}
		for _, a := range g.auras("auraBoost") {
			if !g.sideOK(a.e.Side, a.src.Owner, c.Owner) || !matches(a.e, c.Def) || a.e.Amount == 0 {
				continue
			}
			stat := "ATK/DEF"
			if a.e.Stat == "def" {
				stat = "DEF"
			}
			add("aura", tone(a.e.Amount), "Aura "+signed(a.e.Amount), fmt.Sprintf("%s %s from %s's aura", signed(a.e.Amount), stat, a.src.Def.Name))
		}
		if c.Absorbed != nil {
			add("absorbed", "buff", "Absorbed", fmt.Sprintf("Absorbed %s: fights with %d ATK / %d DEF", c.Absorbed.Def.Name, c.AbsorbAtk, c.AbsorbDef))
		}
		if src := g.dragonWarder(c); src != nil {
			add("warded", "buff", "Warded", "Shielded from enemy effects by "+src.Def.Name)
		}
	}
	for _, e := range c.Granted {
		add("granted", "buff", capitalized(words(e.Op)), "Power-up ability: "+words(e.Op))
	}
	if guarding(c) {
		for _, e := range c.abilities() {
			if e.On == "aura" {
				add("auraOn", "info", "Aura on", "Its aura is in force while it stays face up in defense")
				break
			}
		}
	}
	return out
}

func plural(n int) string {
	if n == 1 {
		return ""
	}
	return "s"
}

func capitalized(s string) string {
	if s == "" {
		return s
	}
	return strings.ToUpper(s[:1]) + s[1:]
}

// binder is the monster whose aura holds c spellbound (see bound), or nil.
func (g *Game) binder(c *Card) *Card {
	if !c.Def.IsMonster() {
		return nil
	}
	for _, a := range g.auras("auraBind") {
		if a.src != c && g.sideOK(a.e.Side, a.src.Owner, c.Owner) && matches(a.e, c.Def) {
			return a.src
		}
	}
	return nil
}

// dragonWarder is the monster keeping enemy effects off dragon c (see warded), or nil.
func (g *Game) dragonWarder(c *Card) *Card {
	if !c.Def.IsMonster() || c.Def.Type != "dragon" {
		return nil
	}
	for _, a := range g.auras("dragonWard") {
		if g.sameTeam(a.src.Owner, c.Owner) {
			return a.src
		}
	}
	return nil
}

func tone(n int) string {
	if n < 0 {
		return "debuff"
	}
	return "buff"
}

func signed(n int) string {
	if n > 0 {
		return fmt.Sprintf("+%d", n)
	}
	return fmt.Sprint(n)
}

// words turns an op name ("trapImmune") into words ("trap immune").
func words(op string) string {
	var b strings.Builder
	for i, r := range op {
		if unicode.IsUpper(r) && i > 0 {
			b.WriteRune(' ')
		}
		b.WriteRune(unicode.ToLower(r))
	}
	return b.String()
}
