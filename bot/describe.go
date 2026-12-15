package bot

import (
	"fmt"
	"sort"
	"strings"

	"duelistRoses/game/engine"
)

// This file turns an observation into the text a language model reads. The
// model plays far better when the arithmetic is done for it, so beside the
// raw position it gets a map of the board, a reading of the threats on both
// sides, and every legal action annotated with what it would lead to: how a
// battle ends, what a square is worth, what can hit a monster once it gets
// there. Cheaper models in particular lean on these notes. Everything here
// comes from the redacted view, so nothing hidden leaks into the prompt.

// ActionText describes a legal action briefly, the way administrators see it
// next to the model's reasoning.
func ActionText(o Observation, a engine.Action) string { return read(o).actionText(a) }

// Describe renders an observation as the text a model reads.
func Describe(o Observation) string {
	b := read(o)
	var w strings.Builder
	b.writeSituation(&w)
	b.writeMap(&w)
	b.writeLeaders(&w)
	b.writeField(&w)
	b.writeHand(&w)
	b.writeThreats(&w)

	if p := b.o.View.Pending; p != nil {
		fmt.Fprintf(&w, "\nYOU MUST MAKE A SELECTION: %s\n", p.Prompt)
	}
	if adv := b.advice(); adv != "" {
		w.WriteString("\nRULE-BASED ADVICE: a simple scoring engine ranks these actions best: " + adv +
			". It is usually sound about safety and easy wins but cannot plan ahead; follow it unless you see something clearly better.\n")
	}
	w.WriteString("\nLEGAL ACTIONS (pick one number; notes in [brackets] are worked out for you from what you can see):\n")
	for i, a := range o.Legal {
		fmt.Fprintf(&w, "%d: %s", i, b.actionText(a))
		if note := b.actionNote(a); note != "" {
			fmt.Fprintf(&w, " [%s]", note)
		}
		w.WriteString("\n")
	}
	return w.String()
}

// --- the position -------------------------------------------------------------

func (b board) writeSituation(w *strings.Builder) {
	v := b.o.View
	fmt.Fprintf(w, "SITUATION\nYou are seat %d (team %d). Round %d", b.o.Seat, b.me.Team, v.Round)
	if v.MaxRounds > 0 {
		fmt.Fprintf(w, " of %d (after round %d the team with more total LP wins)", v.MaxRounds, v.MaxRounds)
	}
	w.WriteString(".\n")

	ours, theirs := b.teamLP()
	lead := "level"
	switch {
	case ours > theirs:
		lead = fmt.Sprintf("you lead by %d", ours-theirs)
	case ours < theirs:
		lead = fmt.Sprintf("you trail by %d", theirs-ours)
	}
	fmt.Fprintf(w, "LP: your team %d, enemy team %d (%s).\n", ours, theirs, lead)

	next := b.me.Stars + v.StarsPerTurn
	if v.MaxStars > 0 && next > v.MaxStars {
		next = v.MaxStars
	}
	fmt.Fprintf(w, "Your summoning stars: %d now (%d at the start of your next turn). Card plays left this turn: %d.\n",
		b.me.Stars, next, b.me.PlaysLeft)

	monsters, spells := b.fieldCount(b.o.Seat)
	fmt.Fprintf(w, "Your field: %d monsters (limit %d), %d spells/traps (limit %d).\n", monsters, v.MaxMonsters, spells, v.MaxSpells)
	if v.QuietTurns >= 4 {
		fmt.Fprintf(w, "Nothing has been attacked or destroyed for %d turns: the duel is stalled.\n", v.QuietTurns)
	}
	if b.me.LeaderActed {
		w.WriteString("Your leader has already moved this turn.\n")
	}
}

func (b board) teamLP() (ours, theirs int) {
	for _, s := range b.o.View.Seats {
		if !s.Alive {
			continue
		}
		if s.Team == b.me.Team {
			ours += s.LP
		} else {
			theirs += s.LP
		}
	}
	return
}

func (b board) fieldCount(seat int) (monsters, spells int) {
	for _, c := range b.cards {
		if c.Owner != seat {
			continue
		}
		if def := b.def(c.Num); def != nil && def.IsMonster() {
			monsters++
		} else {
			spells++
		}
	}
	return
}

// terrainCode is a terrain's two-letter mark on the map.
var terrainCode = map[string]string{
	engine.TerrainNormal: ".", engine.TerrainSogen: "so", engine.TerrainForest: "fo",
	engine.TerrainWasteland: "wa", engine.TerrainMountain: "mo", engine.TerrainUmi: "um",
	engine.TerrainYami: "ya", engine.TerrainToon: "to", engine.TerrainCrush: "cr",
	engine.TerrainLabyrinth: "##",
}

func (b board) writeMap(w *strings.Builder) {
	v := b.o.View
	fmt.Fprintf(w, "\nMAP (%dx%d; north is up, x grows east, y grows north)\n", v.Size, v.Size)
	fmt.Fprintf(w, "Marks: @ME your leader, @E<seat> enemy leader, @A<seat> ally leader; Y<id> your card, E<id> enemy card, A<id> ally card; "+
		"empty squares show terrain: . normal, so sogen, fo forest, wa wasteland, mo mountain, um umi, ya yami, to toon, cr crush, ## labyrinth.\n")
	const cell = 6
	w.WriteString(strings.Repeat(" ", 4))
	for x := -b.half; x <= b.half; x++ {
		fmt.Fprintf(w, "%*s", cell, fmt.Sprintf("x%d", x))
	}
	w.WriteString("\n")
	leaders := map[engine.Pos]engine.SeatView{}
	for _, s := range v.Seats {
		if s.Alive {
			leaders[engine.Pos{X: s.LeaderX, Y: s.LeaderY}] = s
		}
	}
	for y := b.half; y >= -b.half; y-- {
		fmt.Fprintf(w, "%4s", fmt.Sprintf("y%d", y))
		for x := -b.half; x <= b.half; x++ {
			p := engine.Pos{X: x, Y: y}
			mark := terrainCode[b.terrain(p)]
			if mark == "" {
				mark = "?"
			}
			if c, ok := b.cards[p]; ok {
				mark = b.sideLetter(c.Owner) + fmt.Sprint(c.ID)
			}
			if s, ok := leaders[p]; ok {
				switch {
				case s.Index == b.o.Seat:
					mark = "@ME"
				case s.Team == b.me.Team:
					mark = fmt.Sprintf("@A%d", s.Index)
				default:
					mark = fmt.Sprintf("@E%d", s.Index)
				}
			}
			fmt.Fprintf(w, "%*s", cell, mark)
		}
		w.WriteString("\n")
	}
}

func (b board) sideLetter(owner int) string {
	switch {
	case owner == b.o.Seat:
		return "Y"
	case !b.enemy(owner):
		return "A"
	}
	return "E"
}

func (b board) writeLeaders(w *strings.Builder) {
	w.WriteString("\nDUELISTS\n")
	for _, s := range b.o.View.Seats {
		side := "enemy"
		switch {
		case s.Index == b.o.Seat:
			side = "you"
		case s.Team == b.me.Team:
			side = "ally"
		}
		if !s.Alive {
			fmt.Fprintf(w, "- seat %d (%s): out of the duel\n", s.Index, side)
			continue
		}
		fmt.Fprintf(w, "- seat %d (%s), leader at (%d, %d): %d LP, %d cards in hand, %d in deck, %d monsters on the field",
			s.Index, side, s.LeaderX, s.LeaderY, s.LP, s.HandCount, s.DeckCount, b.monstersOf(s.Index))
		if s.Index != b.o.Seat {
			fmt.Fprintf(w, ", %d summoning stars", s.Stars)
		}
		if ld := b.def(s.LeaderNum); ld != nil && s.LeaderNum >= 0 {
			fmt.Fprintf(w, ", deck leader %s", ld.Name)
		}
		w.WriteString("\n")
		if len(s.Graveyard) > 0 {
			fmt.Fprintf(w, "  graveyard (%d): %s\n", len(s.Graveyard), b.graveText(s.Graveyard))
		}
	}
	if len(b.o.View.Peek) > 0 {
		for _, p := range b.o.View.Peek {
			var names []string
			for _, n := range p.Cards {
				names = append(names, defText(b.def(n)))
			}
			fmt.Fprintf(w, "- you can see seat %d's hand: %s\n", p.Seat, strings.Join(names, "; "))
		}
	}
}

func (b board) monstersOf(seat int) int {
	n, _ := b.fieldCount(seat)
	return n
}

// graveText names a graveyard's cards, most recent last, counting repeats.
func (b board) graveText(nums []int) string {
	const shown = 20
	start := 0
	if len(nums) > shown {
		start = len(nums) - shown
	}
	var parts []string
	for _, n := range nums[start:] {
		if def := b.def(n); def != nil {
			if def.IsMonster() {
				parts = append(parts, fmt.Sprintf("%s (%d/%d)", def.Name, def.Atk, def.Def))
			} else {
				parts = append(parts, def.Name)
			}
		}
	}
	text := strings.Join(parts, ", ")
	if start > 0 {
		text = fmt.Sprintf("...%d older, then %s", start, text)
	}
	return text
}

func (b board) writeField(w *strings.Builder) {
	w.WriteString("\nCARDS ON THE FIELD\n")
	if len(b.o.View.Cards) == 0 {
		w.WriteString("- none\n")
	}
	cards := append([]engine.CardView{}, b.o.View.Cards...)
	// Yours first, then allies, then enemies: easier to read.
	rank := func(c engine.CardView) int {
		switch b.sideLetter(c.Owner) {
		case "Y":
			return 0
		case "A":
			return 1
		}
		return 2
	}
	sort.SliceStable(cards, func(i, j int) bool { return rank(cards[i]) < rank(cards[j]) })
	myLeader := engine.Pos{X: b.me.LeaderX, Y: b.me.LeaderY}
	for _, c := range cards {
		at := engine.Pos{X: c.X, Y: c.Y}
		side := map[string]string{"Y": "yours", "A": "ally", "E": "enemy"}[b.sideLetter(c.Owner)]
		fmt.Fprintf(w, "- #%d %s %s at (%d, %d) on %s", c.ID, side, b.cardText(c), c.X, c.Y, b.terrain(at))
		if c.Spellbound != 0 {
			w.WriteString(", SPELLBOUND (cannot move or attack)")
		}
		if c.Owner == b.o.Seat {
			if c.Acted {
				w.WriteString(", already acted this turn")
			} else {
				w.WriteString(", can still act")
			}
		}
		w.WriteString(".")

		def := b.def(c.Num)
		if c.Hidden {
			if b.enemy(c.Owner) {
				if d := dist(at, myLeader); d <= 2 {
					fmt.Fprintf(w, " %d squares from your leader.", d)
				}
			}
			w.WriteString("\n")
			continue
		}
		if def != nil && def.IsMonster() {
			reach := reachOf(def, b.terrain(at))
			if c.FaceDown {
				reach = 1
			}
			fmt.Fprintf(w, " Moves %d.", reach)
			if b.enemy(c.Owner) {
				d := dist(at, myLeader)
				fmt.Fprintf(w, " %d squares from your leader", d)
				if d <= reach && c.Spellbound == 0 {
					fmt.Fprintf(w, " - CAN ATTACK YOUR LEADER NEXT TURN for about %d", c.Atk)
				}
				w.WriteString(".")
			} else if c.Owner == b.o.Seat {
				fmt.Fprintf(w, " %d squares from the nearest enemy leader.", b.toEnemy(at))
				if note := b.dangerNote(c, def, at); note != "" {
					w.WriteString(" " + note)
				}
			}
			if t := abilityText(def); t != "" {
				fmt.Fprintf(w, " Ability: %s", t)
			}
		}
		w.WriteString("\n")
	}
}

// dangerNote says what could hit one of our monsters where it stands, and
// whether it survives in either position.
func (b board) dangerNote(c engine.CardView, def *engine.CardDef, at engine.Pos) string {
	threat, by := b.menaceBy(at, -1)
	if threat == 0 {
		return ""
	}
	atk, guard := c.Atk, c.Def
	switch {
	case c.Defense && guard >= threat:
		return fmt.Sprintf("Threatened by %s (%d ATK) but its DEF %d holds.", by, threat, guard)
	case c.Defense:
		return fmt.Sprintf("THREATENED by %s (%d ATK): it would fall even in defense (DEF %d), though defense spares your LP.", by, threat, guard)
	case atk >= threat:
		return fmt.Sprintf("Within reach of %s (%d ATK), which it beats or ties.", by, threat)
	case guard >= threat:
		return fmt.Sprintf("THREATENED by %s (%d ATK): in attack position it loses and you take %d; in defense its DEF %d would hold.", by, threat, threat-atk, guard)
	}
	return fmt.Sprintf("THREATENED by %s (%d ATK): it loses in attack (you take %d) and in defense; move it away or accept the loss.", by, threat, threat-atk)
}

func (b board) writeHand(w *strings.Builder) {
	w.WriteString("\nYOUR HAND (playable onto an empty square next to your leader, or onto your own monster to fuse/equip)\n")
	if len(b.o.View.Hand) == 0 {
		w.WriteString("- empty\n")
	}
	for _, h := range b.o.View.Hand {
		def := b.def(h.Num)
		fmt.Fprintf(w, "- #%d %s", h.ID, defText(def))
		if def != nil && def.IsMonster() && def.Level > b.me.Stars {
			fmt.Fprintf(w, " - needs %d stars, you have %d", def.Level, b.me.Stars)
		}
		w.WriteString("\n")
	}

	// Fusions the model could set up, now or over the coming turns.
	if b.o.Fuse == nil {
		return
	}
	var lines []string
	seen := map[string]bool{}
	add := func(line string) {
		if !seen[line] && len(lines) < 10 {
			seen[line] = true
			lines = append(lines, line)
		}
	}
	hand := b.o.View.Hand
	for _, c := range b.o.View.Cards {
		if c.Owner != b.o.Seat {
			continue
		}
		base := b.def(c.Num)
		if base == nil || !base.IsMonster() {
			continue
		}
		for _, h := range hand {
			if r := b.fuse(base, b.def(h.Num)); r != nil {
				add(fmt.Sprintf("field #%d %s + hand #%d %s -> %s (play the hand card onto it)", c.ID, base.Name, h.ID, b.def(h.Num).Name, monsterLine(r)))
			}
		}
	}
	for i := range hand {
		for j := i + 1; j < len(hand); j++ {
			x, y := b.def(hand[i].Num), b.def(hand[j].Num)
			if r := b.fuse(x, y); r != nil {
				add(fmt.Sprintf("hand #%d %s + hand #%d %s -> %s (play one now, the other onto it on a later turn)", hand[i].ID, x.Name, hand[j].ID, y.Name, monsterLine(r)))
			}
		}
	}
	if len(lines) > 0 {
		w.WriteString("Fusions you can make:\n")
		for _, l := range lines {
			w.WriteString("- " + l + "\n")
		}
	}
}

func (b board) fuse(x, y *engine.CardDef) *engine.CardDef {
	if b.o.Fuse == nil || x == nil || y == nil || !x.IsMonster() || !y.IsMonster() {
		return nil
	}
	return b.o.Fuse(x, y)
}

func monsterLine(d *engine.CardDef) string {
	return fmt.Sprintf("%s (%s, ATK %d DEF %d)", d.Name, d.Type, d.Atk, d.Def)
}

func (b board) writeThreats(w *strings.Builder) {
	w.WriteString("\nTHREATS AND CHANCES (worked out from visible cards; face-down cards are unknown)\n")
	myLeader := engine.Pos{X: b.me.LeaderX, Y: b.me.LeaderY}

	// Danger to our leader next turn.
	var attackers []string
	total := 0
	for _, c := range b.o.View.Cards {
		if !b.enemy(c.Owner) || c.Hidden || c.Spellbound != 0 {
			continue
		}
		def := b.def(c.Num)
		if def == nil || !def.IsMonster() {
			continue
		}
		at := engine.Pos{X: c.X, Y: c.Y}
		if dist(at, myLeader) <= reachOf(def, b.terrain(at)) {
			attackers = append(attackers, fmt.Sprintf("#%d %s (%d)", c.ID, def.Name, c.Atk))
			total += c.Atk
		}
	}
	unknown := b.hiddenNear(myLeader, 1)
	switch {
	case len(attackers) == 0 && len(unknown) == 0:
		w.WriteString("- Your leader: no visible enemy monster can reach it next turn.\n")
	default:
		fmt.Fprintf(w, "- Your leader (%d LP) can be hit next turn by: %s", b.me.LP, strings.Join(attackers, ", "))
		if len(attackers) == 0 {
			w.WriteString("no visible monster")
		}
		fmt.Fprintf(w, " - %d ATK in total", total)
		if len(unknown) > 0 {
			fmt.Fprintf(w, ", plus unknown face-down cards next to it (%s)", strings.Join(unknown, ", "))
		}
		w.WriteString(". " + b.hitText(b.leaderDanger(myLeader)) + "\n")
		if b.severe(b.leaderDanger(myLeader)) {
			w.WriteString("  >>> YOUR LEADER IS IN DANGER. Before anything else: step your leader out of reach, destroy the attacker with a WIN battle, or put a monster between them. Do not end your turn leaving it there.\n")
			if esc := b.escapes(); esc != "" {
				w.WriteString("  Leader moves this turn: " + esc + "\n")
			} else if b.me.LeaderActed {
				w.WriteString("  Your leader has already moved this turn.\n")
			}
		}
	}

	// Our direct attacks available now.
	for _, s := range b.enemyLeaders() {
		var hits []string
		sum := 0
		counted := map[int]bool{}
		for _, a := range b.o.Legal {
			if a.Type == engine.ActMove && a.X == s.LeaderX && a.Y == s.LeaderY && !counted[a.CardID] {
				counted[a.CardID] = true
				c := b.byID[a.CardID]
				hits = append(hits, fmt.Sprintf("#%d (%d)", c.ID, c.Atk))
				sum += c.Atk
			}
		}
		if len(hits) == 0 {
			continue
		}
		fmt.Fprintf(w, "- Seat %d's leader (%d LP) can be attacked directly right now by %s: %d damage in total", s.Index, s.LP, strings.Join(hits, ", "), sum)
		if sum >= s.LP {
			w.WriteString(" - ENOUGH TO KNOCK THEM OUT THIS TURN. Do it.")
		}
		w.WriteString(".\n")
	}

	// Enemy monsters ours can beat now.
	var targets []string
	for _, a := range b.o.Legal {
		if a.Type != engine.ActMove {
			continue
		}
		occ, ok := b.cards[engine.Pos{X: a.X, Y: a.Y}]
		if !ok || !b.enemy(occ.Owner) || occ.Hidden {
			continue
		}
		if out, win := b.battleOutcome(b.byID[a.CardID], occ); win {
			targets = append(targets, fmt.Sprintf("#%d onto #%d (%s)", a.CardID, occ.ID, out))
		}
	}
	if len(targets) > 0 {
		fmt.Fprintf(w, "- Battles you win right now: %s.\n", strings.Join(targets, "; "))
	}

	// How the enemy leader is protected.
	for _, s := range b.enemyLeaders() {
		at := engine.Pos{X: s.LeaderX, Y: s.LeaderY}
		guards := 0
		for _, c := range b.o.View.Cards {
			if b.enemy(c.Owner) && dist(engine.Pos{X: c.X, Y: c.Y}, at) <= 1 {
				guards++
			}
		}
		fmt.Fprintf(w, "- Seat %d's leader at (%d, %d): %d enemy cards right next to it.\n", s.Index, s.LeaderX, s.LeaderY, guards)
	}
}

// hiddenNear lists unknown enemy face-down cards within ring distance r of p
// (the eight surrounding squares for r = 1).
func (b board) hiddenNear(p engine.Pos, r int) []string {
	return b.hiddenWithin(p, r, engine.Pos.Ring)
}

// trapsNear lists unknown enemy face-down cards that would spring as a
// limited-range trap on a monster stepping onto p: on it, or one square
// north, south, east or west of it.
func (b board) trapsNear(p engine.Pos) []string {
	return b.hiddenWithin(p, 1, engine.Pos.Steps)
}

func (b board) hiddenWithin(p engine.Pos, r int, distance func(engine.Pos, engine.Pos) int) []string {
	var out []string
	for _, c := range b.o.View.Cards {
		if !c.Hidden || !b.enemy(c.Owner) {
			continue
		}
		if distance(p, engine.Pos{X: c.X, Y: c.Y}) <= r {
			out = append(out, fmt.Sprintf("#%d", c.ID))
		}
	}
	sort.Strings(out)
	return out
}

// menaceBy is menaceExcept that also names the monster.
func (b board) menaceBy(p engine.Pos, skip int) (int, string) {
	worst, by := 0, ""
	for pos, c := range b.cards {
		if c.ID == skip || !b.enemy(c.Owner) || c.Hidden || c.Spellbound != 0 {
			continue
		}
		def := b.def(c.Num)
		if def == nil || !def.IsMonster() {
			continue
		}
		if dist(pos, p) > reachOf(def, b.terrain(pos)) {
			continue
		}
		if atk := strength(def.Atk, c.AtkMod, def, b.terrain(p)); atk > worst {
			worst, by = atk, fmt.Sprintf("enemy #%d %s", c.ID, def.Name)
		}
	}
	return worst, by
}

// --- cards ---------------------------------------------------------------------

func defText(def *engine.CardDef) string {
	if def == nil {
		return "unknown card"
	}
	if def.IsMonster() {
		s := fmt.Sprintf("%s (level %d %s/%s monster, ATK %d DEF %d%s)", def.Name, def.Level, def.Type, def.Attribute, def.Atk, def.Def, terrainHint(def))
		if t := abilityText(def); t != "" {
			s += " Ability: " + t
		}
		return s
	}
	text := def.Text
	if text == "" {
		text = "no effect"
	}
	return fmt.Sprintf("%s (%s: %s)", def.Name, def.Kind, text)
}

// terrainHint says where a monster is strong and weak.
func terrainHint(def *engine.CardDef) string {
	strong, weak := engine.TypeTerrain(def.Type)
	strong = append(append([]string{}, strong...), def.Favors...)
	var parts []string
	if len(strong) > 0 {
		parts = append(parts, "strong on "+strings.Join(strong, "/"))
	}
	if len(weak) > 0 {
		parts = append(parts, "weak on "+strings.Join(weak, "/"))
	}
	if len(parts) == 0 {
		return ""
	}
	return "; " + strings.Join(parts, ", ")
}

func abilityText(def *engine.CardDef) string {
	if def == nil || !def.IsMonster() {
		return ""
	}
	return strings.TrimSpace(def.Text)
}

func (b board) cardText(c engine.CardView) string {
	if c.Hidden {
		s := "face-down card (unknown"
		if c.Class != "" {
			s += ", scouted as " + c.Class
		}
		if c.Type != "" {
			s += ", type " + c.Type
		}
		return s + ")"
	}
	def := b.def(c.Num)
	if def == nil {
		return "unknown card"
	}
	facing := "face-up"
	if c.FaceDown {
		facing = "face-down"
	}
	if !def.IsMonster() {
		return fmt.Sprintf("%s (%s %s: %s)", def.Name, facing, def.Kind, def.Text)
	}
	position := "attack"
	if c.Defense {
		position = "defense"
	}
	terrain := ""
	switch {
	case c.Terrain > 0:
		terrain = fmt.Sprintf(", +%d from terrain", c.Terrain)
	case c.Terrain < 0:
		terrain = fmt.Sprintf(", %d from terrain", c.Terrain)
	}
	return fmt.Sprintf("%s (%s monster, ATK %d DEF %d here%s, %s, %s position)", def.Name, def.Type, c.Atk, c.Def, terrain, facing, position)
}

// --- actions -------------------------------------------------------------------

func (b board) actionText(a engine.Action) string {
	target := engine.Pos{X: a.X, Y: a.Y}
	name := func(id int) string {
		if def := b.def(b.byID[id].Num); def != nil {
			return fmt.Sprintf("#%d %s", id, def.Name)
		}
		return fmt.Sprintf("#%d", id)
	}
	switch a.Type {
	case engine.ActSummon:
		var names []string
		for _, id := range a.CardIDs {
			if d := b.def(b.hand[id]); d != nil {
				names = append(names, d.Name)
			} else {
				names = append(names, "card")
			}
		}
		what := strings.Join(names, " + ")
		if occupant, ok := b.cards[target]; ok {
			return fmt.Sprintf("play %s from hand onto your %s at (%d, %d) to combine them", what, name(occupant.ID), a.X, a.Y)
		}
		if len(a.CardIDs) > 1 {
			return fmt.Sprintf("combine %s from hand at (%d, %d) on %s", what, a.X, a.Y, b.terrain(target))
		}
		return fmt.Sprintf("play %s from hand at (%d, %d) on %s", what, a.X, a.Y, b.terrain(target))
	case engine.ActMove:
		flipPrefix := ""
		if a.Flip {
			flipPrefix = "flip and "
		}
		for _, s := range b.enemyLeaders() {
			if s.LeaderX == a.X && s.LeaderY == a.Y {
				return fmt.Sprintf("%s%s attacks the enemy leader of seat %d directly (%d LP left) for %d damage", flipPrefix, name(a.CardID), s.Index, s.LP, b.byID[a.CardID].Atk)
			}
		}
		if occupant, ok := b.cards[target]; ok {
			if !b.enemy(occupant.Owner) {
				return fmt.Sprintf("%smove %s onto your %s at (%d, %d) to combine them", flipPrefix, name(a.CardID), name(occupant.ID), a.X, a.Y)
			}
			return fmt.Sprintf("%s%s attacks enemy %s at (%d, %d)", flipPrefix, name(a.CardID), b.cardText(occupant), a.X, a.Y)
		}
		if c := b.byID[a.CardID]; c.Owner == b.o.Seat {
			if def := b.def(c.Num); def != nil && castOnMove(def, c) {
				return fmt.Sprintf("move %s to (%d, %d) and activate it there: %s", name(a.CardID), a.X, a.Y, def.Text)
			}
		}
		return fmt.Sprintf("%smove %s to (%d, %d) on %s", flipPrefix, name(a.CardID), a.X, a.Y, b.terrain(target))
	case engine.ActFlip:
		if def := b.def(b.byID[a.CardID].Num); def != nil && !def.IsMonster() {
			return fmt.Sprintf("activate %s: %s", name(a.CardID), def.Text)
		}
		return fmt.Sprintf("flip %s face up", name(a.CardID))
	case engine.ActPosition:
		if a.Defense {
			if a.Flip {
				return fmt.Sprintf("flip %s face up in defense position", name(a.CardID))
			}
			return fmt.Sprintf("switch %s to defense position", name(a.CardID))
		}
		return fmt.Sprintf("switch %s to attack position", name(a.CardID))
	case engine.ActLeader:
		if c, ok := b.cards[engine.Pos{X: a.X, Y: a.Y}]; ok {
			return fmt.Sprintf("move your leader to (%d, %d), eating (destroying) your own %s there", a.X, a.Y, name(c.ID))
		}
		return fmt.Sprintf("move your leader to (%d, %d)", a.X, a.Y)
	case engine.ActChoose:
		if p := b.o.View.Pending; p != nil && a.Choice < len(p.Options) {
			return "choose " + p.Options[a.Choice].Label
		}
		return "choose"
	case engine.ActEndTurn:
		return "end your turn"
	}
	return a.Type
}

// actionNote is what an action would lead to, as far as the visible board
// tells.
func (b board) actionNote(a engine.Action) string {
	target := engine.Pos{X: a.X, Y: a.Y}
	switch a.Type {
	case engine.ActSummon:
		return b.summonNote(a, target)
	case engine.ActMove:
		return b.moveNote(a, target)
	case engine.ActFlip:
		c := b.byID[a.CardID]
		def := b.def(c.Num)
		if def == nil {
			return ""
		}
		if !def.IsMonster() {
			return b.spellPrediction(def, engine.Pos{X: c.X, Y: c.Y})
		}
		note := "reveals it to the enemy; uses this card's order for the turn"
		if reachOf(def, b.terrain(engine.Pos{X: c.X, Y: c.Y})) > 1 {
			note += "; face up on terrain it favours it will move 2 squares"
		}
		if t := abilityText(def); t != "" {
			note += "; its ability: " + t
		}
		return note
	case engine.ActPosition:
		return b.positionNote(a)
	case engine.ActLeader:
		return b.leaderNote(target)
	case engine.ActChoose:
		if p := b.o.View.Pending; p != nil && a.Choice < len(p.Options) {
			if def := b.optionDef(p.Options[a.Choice].Num); def != nil {
				return defText(def)
			}
		}
	case engine.ActEndTurn:
		return b.endTurnNote()
	}
	return ""
}

func (b board) summonNote(a engine.Action, target engine.Pos) string {
	def := b.def(b.hand[a.CardIDs[0]])
	if def == nil {
		return ""
	}
	if len(a.CardIDs) >= 2 {
		def2 := b.def(b.hand[a.CardIDs[1]])
		if def2 != nil {
			terrain := b.terrain(target)
			if r := b.fuse(def, def2); r != nil {
				return fmt.Sprintf("FUSES into %s, ATK %d DEF %d on %s (costs %d stars)", r.Name, strength(r.Atk, 0, r, terrain), strength(r.Def, 0, r, terrain), terrain, max(def.Level, def2.Level))
			}
			monDef, eqDef := def, def2
			if !monDef.IsMonster() {
				monDef, eqDef = def2, def
			}
			if monDef.IsMonster() && eqDef.Effect != nil && eqDef.Effect.Op == "equip" {
				amt := eqDef.Effect.Amount
				return fmt.Sprintf("summons %s powered up to ATK %d DEF %d on %s (costs %d stars)", monDef.Name, strength(monDef.Atk, amt, monDef, terrain), strength(monDef.Def, amt, monDef, terrain), terrain, monDef.Level)
			}
		}
	}
	if occ, ok := b.cards[target]; ok {
		base := b.def(occ.Num)
		if r := b.fuse(base, def); r != nil {
			return fmt.Sprintf("FUSES into %s, ATK %d DEF %d on %s", r.Name, strength(r.Atk, 0, r, b.terrain(target)), strength(r.Def, 0, r, b.terrain(target)), b.terrain(target))
		}
		if def.Effect != nil && def.Effect.Op == "equip" && base != nil {
			return fmt.Sprintf("power-up: %s ATK %d -> %d", base.Name, occ.Atk, occ.Atk+def.Effect.Amount)
		}
		return "combines: " + def.Text
	}
	terrain := b.terrain(target)
	if !def.IsMonster() {
		near := b.nearestEnemyCard(target)
		if def.Kind == engine.KindTrap {
			return fmt.Sprintf("free; lands face down and springs on an enemy that comes close; nearest enemy card %d squares away", near)
		}
		note := "free; lands face down; you may flip it THIS SAME TURN to activate it (flipping is its order)"
		if pred := b.spellPrediction(def, target); pred != "" {
			note += "; if activated now: " + pred
		}
		return note
	}
	if terrain == engine.TerrainCrush && def.Type != "immortal" && def.Atk >= 1500 {
		return "DESTROYED AT ONCE by crush terrain"
	}
	atk := strength(def.Atk, 0, def, terrain)
	guard := strength(def.Def, 0, def, terrain)
	var parts []string
	parts = append(parts, fmt.Sprintf("costs %d of your %d stars", def.Level, b.me.Stars))
	bonus := def.Bonus(terrain)
	switch {
	case bonus > 0:
		parts = append(parts, fmt.Sprintf("STRONG here: ATK %d DEF %d", atk, guard))
	case bonus < 0:
		parts = append(parts, fmt.Sprintf("WEAK here: ATK %d DEF %d", atk, guard))
	default:
		parts = append(parts, fmt.Sprintf("ATK %d DEF %d here", atk, guard))
	}
	parts = append(parts, fmt.Sprintf("%d squares from the enemy leader", b.toEnemy(target)))
	if m, by := b.menaceBy(target, -1); m > 0 {
		switch {
		case m > atk && m > guard:
			parts = append(parts, fmt.Sprintf("RISK: %s (%d ATK) can destroy it next turn", by, m))
		case m > atk:
			parts = append(parts, fmt.Sprintf("risk: %s (%d ATK) beats its ATK; switch to defense (DEF %d) to hold", by, m, guard))
		default:
			parts = append(parts, fmt.Sprintf("%s (%d ATK) can reach it but would lose", by, m))
		}
	}
	return strings.Join(parts, "; ")
}

func (b board) moveNote(a engine.Action, target engine.Pos) string {
	c := b.byID[a.CardID]
	def := b.def(c.Num)
	if def == nil {
		return ""
	}
	from := engine.Pos{X: c.X, Y: c.Y}
	for _, s := range b.enemyLeaders() {
		if s.LeaderX == target.X && s.LeaderY == target.Y {
			left := s.LP - c.Atk
			if left <= 0 {
				return "THIS KNOCKS THEM OUT (unless a trap stops it)"
			}
			return fmt.Sprintf("they drop to %d LP; a face-down enemy trap may stop it", left)
		}
	}
	occ, occupied := b.cards[target]
	if !def.IsMonster() && !occupied && castOnMove(def, c) {
		return b.spellPrediction(def, target)
	}
	if !def.IsMonster() {
		if occupied && !b.enemy(occ.Owner) {
			if base := b.def(occ.Num); base != nil && def.Effect != nil && def.Effect.Op == "equip" {
				return fmt.Sprintf("power-up: %s ATK %d -> %d", base.Name, occ.Atk, occ.Atk+def.Effect.Amount)
			}
		}
		return ""
	}
	if occupied {
		if !b.enemy(occ.Owner) {
			if r := b.fuse(b.def(occ.Num), def); r != nil {
				return fmt.Sprintf("FUSES into %s, ATK %d DEF %d", r.Name, strength(r.Atk, 0, r, b.terrain(target)), strength(r.Def, 0, r, b.terrain(target)))
			}
			return ""
		}
		out, _ := b.battleOutcome(c, occ)
		return out
	}

	terrain := b.terrain(target)
	if terrain == engine.TerrainCrush && def.Type != "immortal" && def.Atk >= 1500 {
		return "DESTROYED by crush terrain"
	}
	atk := strength(def.Atk, c.AtkMod, def, terrain)
	guard := strength(def.Def, c.DefMod, def, terrain)
	var parts []string
	if c.Defense {
		parts = append(parts, "leaves defense position (moving always ends in attack)")
	}
	switch bonus := def.Bonus(terrain); {
	case bonus > 0:
		parts = append(parts, fmt.Sprintf("STRONG there: ATK %d", atk))
	case bonus < 0:
		parts = append(parts, fmt.Sprintf("WEAK there: ATK %d", atk))
	case atk != c.Atk:
		parts = append(parts, fmt.Sprintf("ATK %d there", atk))
	}
	before, after := b.toEnemy(from), b.toEnemy(target)
	switch {
	case after < before:
		parts = append(parts, fmt.Sprintf("advances: %d -> %d squares from the enemy leader", before, after))
	case after > before:
		parts = append(parts, fmt.Sprintf("retreats: %d -> %d squares from the enemy leader", before, after))
	}
	reach := reachOf(def, terrain)
	if c.FaceDown {
		reach = 1
	}
	if after <= reach {
		parts = append(parts, "can attack the enemy leader next turn")
	}
	nowThreat, _ := b.menaceBy(from, -1)
	m, by := b.menaceBy(target, -1)
	switch {
	case m > atk && m > guard:
		parts = append(parts, fmt.Sprintf("RISK: %s (%d ATK) can destroy it there next turn", by, m))
	case m > atk:
		parts = append(parts, fmt.Sprintf("risk: %s (%d ATK) beats it there unless it switches to defense later", by, m))
	case nowThreat > strength(def.Atk, c.AtkMod, def, b.terrain(from)) && m <= atk:
		parts = append(parts, "ESCAPES the monster threatening it now")
	}
	if hidden := b.trapsNear(target); len(hidden) > 0 {
		parts = append(parts, fmt.Sprintf("next to unknown enemy face-down card(s) %s: possibly a trap", strings.Join(hidden, ", ")))
	}
	myLeader := engine.Pos{X: b.me.LeaderX, Y: b.me.LeaderY}
	if dist(from, myLeader) <= 1 && dist(target, myLeader) > 1 && b.leaderDanger(myLeader) > 0 {
		parts = append(parts, "steps away from your threatened leader")
	}
	return strings.Join(parts, "; ")
}

// battleOutcome predicts our card c attacking enemy card occ, and whether it
// is a clear win. The battle is fought on the defender's square.
func (b board) battleOutcome(c, occ engine.CardView) (string, bool) {
	def := b.def(c.Num)
	if def == nil {
		return "", false
	}
	at := engine.Pos{X: occ.X, Y: occ.Y}
	power := strength(def.Atk, c.AtkMod, def, b.terrain(at))
	caveat := ""
	if len(def.Abilities) > 0 {
		caveat = "; abilities may change this"
	}
	if occ.Hidden {
		note := fmt.Sprintf("GAMBLE: unknown face-down card; your %d ATK attacks it; it could be a weak monster, a strong one, a spell, or a trap. If it is a monster with more than %d ATK you lose your monster and the difference in LP", power, power)
		if killer := power + b.me.LP; killer <= gambleCeiling {
			note += fmt.Sprintf("; DANGEROUS AT YOUR LP: a monster with %d+ ATK would KNOCK YOU OUT", killer)
		}
		return note, false
	}
	theirs := b.def(occ.Num)
	if theirs == nil {
		return "", false
	}
	if !theirs.IsMonster() {
		return fmt.Sprintf("tramples the %s (destroys it)", theirs.Kind), true
	}
	if len(theirs.Abilities) > 0 {
		caveat = "; abilities may change this"
	}
	enemyLP := b.lpOf(occ.Owner)
	after := ""
	if m, by := b.menaceBy(at, occ.ID); m > power {
		after = fmt.Sprintf("; afterwards %s (%d ATK) can hit it there", by, m)
	}
	if occ.Defense {
		switch {
		case power > occ.Def:
			return fmt.Sprintf("WIN: %d vs DEF %d, destroys it, no LP damage (defense)%s%s", power, occ.Def, after, caveat), true
		case power < occ.Def:
			return fmt.Sprintf("BAD: %d vs DEF %d, nothing destroyed and YOU lose %d LP%s%s", power, occ.Def, occ.Def-power, b.selfKO(occ.Def-power), caveat), false
		}
		return fmt.Sprintf("nothing happens: %d vs DEF %d%s", power, occ.Def, caveat), false
	}
	switch {
	case power > occ.Atk:
		return fmt.Sprintf("WIN: %d vs %d, destroys it and they lose %d LP (to %d)%s%s", power, occ.Atk, power-occ.Atk, enemyLP-(power-occ.Atk), after, caveat), true
	case power < occ.Atk:
		return fmt.Sprintf("LOSE: %d vs %d, your monster is destroyed and YOU lose %d LP%s%s", power, occ.Atk, occ.Atk-power, b.selfKO(occ.Atk-power), caveat), false
	}
	return fmt.Sprintf("TRADE: %d vs %d, both destroyed%s", power, occ.Atk, caveat), false
}

// selfKO warns when a loss of this much LP ends our duel.
func (b board) selfKO(loss int) string {
	if loss >= b.me.LP {
		return " - THIS KNOCKS YOU OUT"
	}
	return ""
}

func (b board) lpOf(seat int) int {
	for _, s := range b.o.View.Seats {
		if s.Index == seat {
			return s.LP
		}
	}
	return 0
}

func (b board) nearestEnemyCard(p engine.Pos) int {
	best := b.toEnemy(p)
	if t := b.threat(p); t < best {
		best = t
	}
	return best
}

func (b board) positionNote(a engine.Action) string {
	c := b.byID[a.CardID]
	def := b.def(c.Num)
	if def == nil {
		return ""
	}
	m, by := b.menaceBy(engine.Pos{X: c.X, Y: c.Y}, -1)
	if a.Defense {
		switch {
		case m == 0:
			return fmt.Sprintf("DEF %d; nothing visible threatens it; a defender cannot attack or move without leaving defense", c.Def)
		case c.Def >= m:
			return fmt.Sprintf("HOLDS: DEF %d against %s (%d ATK); the attacker's owner would lose %d LP", c.Def, by, m, c.Def-m)
		}
		return fmt.Sprintf("still falls to %s (%d ATK vs DEF %d), but you take no LP damage", by, m, c.Def)
	}
	if m > c.Atk {
		return fmt.Sprintf("risky: %s (%d ATK) beats its ATK %d", by, m, c.Atk)
	}
	return fmt.Sprintf("ATK %d", c.Atk)
}

func (b board) leaderNote(target engine.Pos) string {
	here := engine.Pos{X: b.me.LeaderX, Y: b.me.LeaderY}
	dHere, dThere := b.leaderDanger(here), b.leaderDanger(target)
	var parts []string
	switch {
	case dThere >= b.me.LP:
		parts = append(parts, fmt.Sprintf("DEADLY: about %d ATK could hit your leader there and knock you out", dThere))
	case dThere < dHere && b.severe(dHere) && dThere == 0:
		parts = append(parts, fmt.Sprintf("ESCAPES: out of reach of everything visible (danger %d -> 0); staying would cost you %d LP", dHere, dHere))
	case dThere < dHere && b.severe(dHere):
		parts = append(parts, fmt.Sprintf("ESCAPES most of it: danger %d -> %d", dHere, dThere))
	case dThere < dHere:
		parts = append(parts, fmt.Sprintf("safer: danger %d -> %d", dHere, dThere))
	case b.severe(dHere) && dThere >= dHere:
		parts = append(parts, fmt.Sprintf("does NOT escape: still in reach there (danger %d)", dThere))
	case dThere > dHere:
		parts = append(parts, fmt.Sprintf("more exposed: danger %d -> %d (%s)", dHere, dThere, strings.TrimSuffix(b.hitText(dThere), ".")))
	}
	before, after := b.toEnemy(here), b.toEnemy(target)
	if after < before {
		parts = append(parts, "your summoning squares move toward the enemy")
	}
	if _, eats := b.cards[target]; eats {
		parts = append(parts, "costs that card")
	}
	return strings.Join(parts, "; ")
}

// hitText says what a hit of this much ATK would do to our leader.
func (b board) hitText(danger int) string {
	switch {
	case danger <= 0:
		return ""
	case danger >= b.me.LP:
		return fmt.Sprintf("LETHAL: %d damage would KNOCK YOU OUT (you have %d LP).", danger, b.me.LP)
	case b.severe(danger):
		return fmt.Sprintf("SEVERE: %d damage would leave you at only %d LP.", danger, b.me.LP-danger)
	}
	return fmt.Sprintf("It would cost you %d LP (to %d).", danger, b.me.LP-danger)
}

// severe is a hit on our leader worth dropping everything to avoid: one that
// takes half our LP or leaves us under 1500.
func (b board) severe(danger int) bool {
	return danger > 0 && (danger*2 >= b.me.LP || b.me.LP-danger < 1500)
}

// escapes lists the leader's legal steps with the danger on each.
func (b board) escapes() string {
	var parts []string
	for i, a := range b.o.Legal {
		if a.Type != engine.ActLeader {
			continue
		}
		p := engine.Pos{X: a.X, Y: a.Y}
		d := b.leaderDanger(p)
		text := fmt.Sprintf("action %d to (%d, %d): danger %d", i, a.X, a.Y, d)
		if d == 0 {
			text += " (SAFE)"
		}
		if c, eats := b.cards[p]; eats {
			text += fmt.Sprintf(", eats your #%d", c.ID)
		}
		parts = append(parts, text)
	}
	return strings.Join(parts, "; ")
}

func (b board) endTurnNote() string {
	idle := 0
	for _, c := range b.o.View.Cards {
		if c.Owner == b.o.Seat && !c.Acted && c.Spellbound == 0 {
			idle++
		}
	}
	var parts []string
	if idle > 0 {
		parts = append(parts, fmt.Sprintf("%d of your cards have not acted", idle))
	}
	if b.me.PlaysLeft > 0 && len(b.o.View.Hand) > 0 {
		parts = append(parts, "you have not played a card this turn")
	}
	if d := b.leaderDanger(engine.Pos{X: b.me.LeaderX, Y: b.me.LeaderY}); b.severe(d) {
		warn := "WARNING: your leader stays in reach of enemy monsters. " + b.hitText(d)
		if !b.me.LeaderActed {
			warn += " Your leader can still move."
		}
		parts = append([]string{warn}, parts...)
	}
	return strings.Join(parts, "; ")
}

// advice is the rule-based bot's top picks for this decision, best first.
func (b board) advice() string {
	h := Heuristic{}
	p := h.plan(b)
	type pick struct {
		i     int
		score float64
	}
	var picks []pick
	for i, a := range b.o.Legal {
		if a.Type == engine.ActEndTurn {
			continue
		}
		if s := p.score(b, a); s > 0 {
			picks = append(picks, pick{i, s})
		}
	}
	sort.SliceStable(picks, func(i, j int) bool { return picks[i].score > picks[j].score })
	if len(picks) == 0 {
		for i, a := range b.o.Legal {
			if a.Type == engine.ActEndTurn {
				return fmt.Sprintf("action %d (end your turn: nothing else scores)", i)
			}
		}
		return ""
	}
	var parts []string
	for _, pk := range picks[:min(3, len(picks))] {
		parts = append(parts, fmt.Sprintf("action %d (%s)", pk.i, b.actionText(b.o.Legal[pk.i])))
	}
	return strings.Join(parts, ", then ")
}

// mon is a visible monster with its card.
type mon struct {
	c   engine.CardView
	def *engine.CardDef
}

// spellPrediction says what a spell would do if activated on square at, as
// far as the visible board tells. Many spells hit both sides: the warnings
// matter most.
func (b board) spellPrediction(def *engine.CardDef, at engine.Pos) string {
	e := def.Effect
	if e == nil || def.Kind != engine.KindSpell {
		return ""
	}
	var faceUp, all []mon
	hiddenFoes := 0
	for _, c := range b.o.View.Cards {
		if c.Hidden {
			if b.enemy(c.Owner) {
				hiddenFoes++
			}
			continue
		}
		d := b.def(c.Num)
		if d == nil || !d.IsMonster() {
			continue
		}
		all = append(all, mon{c, d})
		if !c.FaceDown {
			faceUp = append(faceUp, mon{c, d})
		}
	}
	who := func(m mon) string {
		side := "ENEMY"
		switch {
		case m.c.Owner == b.o.Seat:
			side = "YOUR OWN"
		case !b.enemy(m.c.Owner):
			side = "your ally's"
		}
		return fmt.Sprintf("%s #%d %s (%d ATK)", side, m.c.ID, m.def.Name, m.c.Atk)
	}
	count := func(list []mon) (ours, theirs int, names []string) {
		for _, m := range list {
			if b.enemy(m.c.Owner) {
				theirs++
			} else {
				ours++
			}
			names = append(names, who(m))
		}
		return
	}
	verdict := func(ours, theirs int) string {
		switch {
		case ours == 0 && theirs > 0:
			return "GOOD for you"
		case theirs == 0 && ours > 0:
			return "BAD: hurts only you"
		case ours > theirs:
			return "costs you more than them"
		}
		return "mixed"
	}
	selects := func(d *engine.CardDef) bool {
		return (len(e.Types) == 0 || has(e.Types, d.Type)) && (len(e.Attrs) == 0 || has(e.Attrs, d.Attribute))
	}

	switch e.Op {
	case "destroyWeakest":
		var weakest *mon
		for i := range faceUp {
			if weakest == nil || faceUp[i].c.Atk < weakest.c.Atk {
				weakest = &faceUp[i]
			}
		}
		if weakest == nil {
			return "no face-up monster on the field: it does nothing"
		}
		note := "destroys the weakest FACE-UP monster on the whole field, either side: that is " + who(*weakest)
		if !b.enemy(weakest.c.Owner) {
			note += " - BAD unless it is worth losing (face-down monsters are not counted)"
			if aim := b.aimWeakest(faceUp); aim != "" {
				note += "; " + aim
			}
		} else {
			note += " - GOOD"
		}
		return note
	case "spellbindStrongest":
		var best *mon
		for i := range all {
			if best == nil || all[i].c.Atk > best.c.Atk {
				best = &all[i]
			}
		}
		if best == nil {
			return "no visible monster to spellbind"
		}
		note := "spellbinds the strongest monster on the field, either side: of those you can see, " + who(*best)
		if hiddenFoes > 0 {
			note += " (an unknown face-down enemy monster could be stronger)"
		}
		return note
	case "controlStrongest":
		var best *mon
		for i := range all {
			if b.enemy(all[i].c.Owner) && (best == nil || all[i].c.Atk > best.c.Atk) {
				best = &all[i]
			}
		}
		if best == nil {
			return "takes control of the strongest enemy monster (none visible)"
		}
		return "takes control of the strongest enemy monster: of those you can see, " + who(*best) + " - GOOD"
	case "destroyAll":
		ours, theirs, _ := count(all)
		return fmt.Sprintf("destroys EVERY monster and spell/trap on the field: %d of your monsters, %d visible enemy monsters plus %d unknown enemy cards - %s", ours, theirs, hiddenFoes, verdict(ours, theirs+hiddenFoes))
	case "destroyCross", "spellbindType", "destroyType":
		var hit []mon
		for _, m := range all {
			inLine := m.c.X == at.X || m.c.Y == at.Y
			if (e.Op == "destroyCross" && inLine) || (e.Op != "destroyCross" && selects(m.def)) {
				hit = append(hit, m)
			}
		}
		ours, theirs, names := count(hit)
		verb := "destroys"
		if e.Op == "spellbindType" {
			verb = "spellbinds"
		}
		if len(hit) == 0 {
			return verb + " no visible monster"
		}
		where := ""
		if e.Op == "destroyCross" {
			where = fmt.Sprintf(" in row y=%d and column x=%d", at.Y, at.X)
		}
		return fmt.Sprintf("%s%s: %s - %s", verb, where, strings.Join(names, ", "), verdict(ours, theirs))
	case "burn":
		return fmt.Sprintf("deals %d damage to each enemy duelist", e.Amount)
	case "heal":
		return fmt.Sprintf("restores %d LP (you have %d)", e.Amount, b.me.LP)
	case "swords":
		return "reveals and spellbinds every enemy monster for a while: stops their attacks"
	}
	return ""
}

// aimWeakest explains how to make a "destroy the weakest face-up monster"
// spell hit the weakest enemy instead: our weaker face-up monsters must go
// first (eaten by the leader, used in a fusion, or lost in battle).
func (b board) aimWeakest(faceUp []mon) string {
	target := -1
	var targetName string
	for _, m := range faceUp {
		if b.enemy(m.c.Owner) && (target < 0 || m.c.Atk < target) {
			target, targetName = m.c.Atk, fmt.Sprintf("enemy #%d %s (%d ATK)", m.c.ID, m.def.Name, m.c.Atk)
		}
	}
	if target < 0 {
		return ""
	}
	var blockers []string
	for _, m := range faceUp {
		if b.enemy(m.c.Owner) || m.c.Atk > target {
			continue
		}
		text := fmt.Sprintf("#%d", m.c.ID)
		for i, a := range b.o.Legal {
			if a.Type == engine.ActLeader && a.X == m.c.X && a.Y == m.c.Y {
				text += fmt.Sprintf(" (your leader can eat it: action %d)", i)
			}
		}
		blockers = append(blockers, text)
	}
	return fmt.Sprintf("to make it destroy %s instead, first remove your weaker face-up monsters: %s; then play and flip this spell", targetName, strings.Join(blockers, ", "))
}
