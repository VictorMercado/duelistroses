package content

import "duelistRoses/game/engine"

// Category is what sort of card a card is, the way a card's type line says
// it ("Effect Monster", "Power-up Spell", "Continuous Trap"), and Traits the
// moments and kinds of its effects ("Flip", "Aura", "Triggered by an
// attack"). Both are added to the served catalog (see withFaces) so the
// client never reads the rules data itself. frame is Catalog.Frame's answer.
func Category(def *engine.CardDef, frame string) (string, []string) {
	var traits []string
	add := func(t string) {
		for _, have := range traits {
			if have == t {
				return
			}
		}
		traits = append(traits, t)
	}
	e := def.Effect
	switch def.Kind {
	case engine.KindTrap:
		if e != nil {
			switch e.Trigger {
			case "move":
				add("Trigger: move")
			case "attack":
				add("Trigger: attack")
			case "spell":
				add("Trigger: spell")
			}
			if e.Range == "limited" {
				add("Range: adjacent")
			}
			if e.Permanent {
				return "Continuous Trap", traits
			}
		}
		return "Normal Trap", traits
	case engine.KindRitual:
		return "Ritual Spell", traits
	case engine.KindSpell:
		if e != nil {
			switch e.Op {
			case "equip", "imitation", "morph":
				if len(e.Grant) > 0 {
					add("Grants ability")
				}
				return "Power-up Spell", traits
			case "terrain", "terrainHere", "magicLabyrinth":
				return "Field Spell", traits
			}
		}
		return "Normal Spell", traits
	}

	effects := append([]*engine.Effect{}, def.Abilities...)
	if e != nil {
		effects = append(effects, e)
	}
	for _, a := range effects {
		switch a.On {
		case "flip":
			add("Flip")
		case "battleFlip":
			add("Battle flip")
		case "battle":
			add("Battle")
		case "destroyed":
			add("On destroy")
		case "aura":
			add("Aura")
		case "turn":
			add("Each turn")
		case "move":
			add("On move")
		default:
			add("Passive")
		}
	}
	if def.Leader != nil {
		add("Leader")
	}
	name := map[string]string{"normal": "Normal Monster", "effect": "Effect Monster", "fusion": "Fusion Monster", "ritual": "Ritual Monster"}[frame]
	switch {
	case def.IsGod():
		name = "Divine Monster"
	case name == "", frame == "normal" && len(effects) > 0:
		name = "Effect Monster"
	case (frame == "fusion" || frame == "ritual") && len(effects) > 0:
		name += " · Effect"
	}
	return name, traits
}
