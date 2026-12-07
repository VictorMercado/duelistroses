package game

import (
	"fmt"
	"slices"
	"strings"
	"time"

	"duelistRoses/content"
	"duelistRoses/game/engine"
)

const maxSandboxHistory = 200

type sandboxStep struct {
	ID        int
	Game      *engine.Game
	OptsMap   *content.Map
	Unlimited bool
	Seat      int
	Action    *engine.Action
	Tool      string
	Label     string
	Summary   string
	Events    []engine.Event
}

// viewForGame projects any game snapshot as one view key sees it.
func (r *Room) viewForGame(g *engine.Game, key int) engine.View {
	var view engine.View
	switch {
	case key == adminView:
		view = g.ViewAll()
	case key >= sandboxView:
		view = g.ViewSandbox(key - sandboxView)
		view.Deck = g.DeckOf(key - sandboxView)
		if view.Deck == nil {
			view.Deck = []int{}
		}
	case key >= testerView:
		view = g.ViewFor(key - testerView)
		view.Deck = g.DeckOf(key - testerView)
		if view.Deck == nil {
			view.Deck = []int{}
		}
	case key >= spectatorView:
		view = g.ViewFor((key - spectatorView) % spectatorView)
		view.Legal = nil
		if view.Pending != nil {
			view.Pending.Options = nil
		}
		if key >= teamView {
			view.Hand = []engine.HandCardView{}
		}
	default:
		view = g.ViewFor(key)
	}
	return view
}

func (r *Room) initSandboxHistory() {
	if !r.opts.Sandbox || r.game == nil {
		return
	}
	r.nextStepID++
	r.history = []sandboxStep{{
		ID:        r.nextStepID,
		Game:      r.game.Clone(),
		OptsMap:   r.opts.Map,
		Unlimited: r.unlimited,
		Seat:      -1,
		Label:     "Duel dealt",
	}}
	r.historyCursor = 0
	r.historyPin = -1
	r.broadcastSandbox()
}

func (r *Room) pushSandboxHistory(seat int, action *engine.Action, tool, label string, events []engine.Event) {
	if !r.opts.Sandbox || r.game == nil {
		return
	}
	if r.historyCursor >= 0 && r.historyCursor < len(r.history)-1 {
		r.history = slices.Clone(r.history[:r.historyCursor+1])
		if r.historyPin > r.historyCursor {
			r.historyPin = -1
		}
	}
	var actionCopy *engine.Action
	if action != nil {
		cp := *action
		cp.CardIDs = slices.Clone(action.CardIDs)
		actionCopy = &cp
	}
	r.nextStepID++
	r.history = append(r.history, sandboxStep{
		ID:        r.nextStepID,
		Game:      r.game.Clone(),
		OptsMap:   r.opts.Map,
		Unlimited: r.unlimited,
		Seat:      seat,
		Action:    actionCopy,
		Tool:      tool,
		Label:     label,
		Summary:   summarizeEvents(events),
		Events:    engine.CloneEvents(events),
	})
	if len(r.history) > maxSandboxHistory {
		// Evict the oldest unpinned step so a pinned starting setup stays intact.
		drop := 0
		if r.historyPin == 0 && len(r.history) > 1 {
			drop = 1
		}
		r.history = append(r.history[:drop], r.history[drop+1:]...)
		if r.historyPin > drop {
			r.historyPin--
		}
	}
	r.historyCursor = len(r.history) - 1
	r.broadcastSandbox()
}

func (r *Room) sandboxHistoryInfo() *SandboxHistory {
	if !r.opts.Sandbox {
		return nil
	}
	steps := make([]SandboxStepInfo, len(r.history))
	for i, st := range r.history {
		turnCount, round := 0, 0
		if st.Game != nil {
			turnCount = st.Game.TurnCount
			round = st.Game.Round
		}
		steps[i] = SandboxStepInfo{
			ID:        st.ID,
			Seat:      st.Seat,
			TurnCount: turnCount,
			Round:     round,
			Tool:      st.Tool,
			Label:     st.Label,
			Summary:   st.Summary,
			Events:    len(st.Events),
		}
	}
	return &SandboxHistory{
		Cursor: r.historyCursor,
		Pin:    r.historyPin,
		Steps:  steps,
	}
}

func (r *Room) sandboxInfo() *SandboxInfo {
	if !r.opts.Sandbox {
		return nil
	}
	return &SandboxInfo{
		Follow:    r.follow,
		Unlimited: r.unlimited,
		Hidden:    r.hidden,
		History:   r.sandboxHistoryInfo(),
	}
}

func (r *Room) broadcastSandbox() {
	if !r.opts.Sandbox {
		return
	}
	r.toAdmins(Outgoing{T: "sandbox", Sandbox: r.sandboxInfo()})
}

func (r *Room) sandboxRewind(c *Client, ack, index int) {
	if index < 0 || index >= len(r.history) {
		r.refuse(c, "No such timeline step")
		return
	}
	step := r.history[index]
	r.game = step.Game.Clone()
	r.unlimited = step.Unlimited
	r.opts.Map = step.OptsMap
	r.opts.Size = r.game.Cfg.Size
	r.historyCursor = index
	r.lastActor = -1
	r.followActor()
	r.epoch++
	r.refreshInfo()
	r.broadcastRoom()
	r.schedule()
	r.broadcastSandbox()
	r.broadcastStateFull(nil, c, ack, true)
}

func (r *Room) sandboxPin(c *Client, index int) {
	if index < -1 || index >= len(r.history) {
		r.refuse(c, "No such timeline step")
		return
	}
	r.historyPin = index
	r.broadcastSandbox()
}

func (r *Room) sandboxReplay(c *Client, ack int) {
	if len(r.history) == 0 {
		r.refuse(c, "Nothing to replay yet")
		return
	}
	key := r.viewKey(c)
	frames := make([]replayFrame, len(r.history))
	for i, st := range r.history {
		frames[i] = replayFrame{
			At:     int64(i) * 1000,
			Seat:   st.Seat,
			Action: st.Action,
			Tool:   st.Tool,
			Label:  st.Label,
			State:  r.viewForGame(st.Game, key),
			Events: hideChains(key, st.Events),
		}
	}
	last := r.history[len(r.history)-1].Game
	finished := last != nil && last.Phase == engine.PhaseFinished
	winner := -1
	turns := 0
	if last != nil {
		turns = last.TurnCount
		if finished {
			winner = last.WinnerTeam
		}
	}
	c.send(r.encode(Outgoing{
		T:  "sandboxReplay",
		ID: ack,
		Replay: &SandboxReplay{
			V:      1,
			Room:   r.info,
			Frames: frames,
			End:    replayEnd{Finished: finished, WinnerTeam: winner, Turns: turns, Ended: time.Now().UTC()},
		},
	}))
}

func (r *Room) describeAction(before *engine.Game, seat int, a engine.Action) string {
	cardName := func(id int) string {
		if before != nil {
			if c := before.Cards[id]; c != nil && c.Def != nil {
				return c.Def.Name
			}
		}
		return "card"
	}
	cardNames := func(ids []int) string {
		if len(ids) == 0 {
			return "card"
		}
		parts := make([]string, len(ids))
		for i, id := range ids {
			parts[i] = cardName(id)
		}
		return strings.Join(parts, " + ")
	}
	switch a.Type {
	case engine.ActSummon:
		return fmt.Sprintf("Plays %s → (%d,%d)", cardNames(a.CardIDs), a.X, a.Y)
	case engine.ActMove:
		return fmt.Sprintf("Moves %s → (%d,%d)", cardName(a.CardID), a.X, a.Y)
	case engine.ActFlip:
		return fmt.Sprintf("Flips %s", cardName(a.CardID))
	case engine.ActPosition:
		pos := "attack"
		if a.Defense {
			pos = "defense"
		}
		return fmt.Sprintf("Switches %s → %s", cardName(a.CardID), pos)
	case engine.ActLeader:
		return fmt.Sprintf("Moves leader → (%d,%d)", a.X, a.Y)
	case engine.ActDiscard:
		return fmt.Sprintf("Discards %s", cardNames(a.CardIDs))
	case engine.ActChoose:
		if before != nil && before.Pending != nil && a.Choice >= 0 && a.Choice < len(before.Pending.Options) {
			return fmt.Sprintf("Chooses %s", before.Pending.Options[a.Choice].Label)
		}
		return "Makes a choice"
	case engine.ActEndTurn:
		return "Ends turn"
	case engine.ActConcede:
		return "Concedes"
	default:
		return string(a.Type)
	}
}

func (r *Room) describeTool(before *engine.Game, m incoming) string {
	cardByNum := func(num int) string {
		if r.catalog != nil {
			if d := r.catalog.Card(num); d != nil {
				return d.Name
			}
		}
		return fmt.Sprintf("#%d", num)
	}
	cardByID := func(id int) string {
		if before != nil {
			if c := before.Cards[id]; c != nil && c.Def != nil {
				return c.Def.Name
			}
		}
		return "card"
	}
	switch m.Op {
	case "give":
		if m.Field {
			return fmt.Sprintf("Places %s at (%d,%d)", cardByNum(m.Num), m.X, m.Y)
		}
		return fmt.Sprintf("Gives %s → hand", cardByNum(m.Num))
	case "deck":
		return "Reorders deck"
	case "refresh":
		return "Refreshes turn"
	case "lp":
		return fmt.Sprintf("Sets LP → %d", m.Num)
	case "remove":
		return fmt.Sprintf("Removes %s", cardByID(m.Num))
	case "rarity":
		return fmt.Sprintf("Sets %s → %s", cardByID(m.Num), m.Text)
	case "scatter":
		return "Scatters cards"
	case "map":
		if m.Map != "" {
			return fmt.Sprintf("Map → %s", m.Map)
		}
		return "Generates new map"
	case "unlimited":
		if m.On {
			return "Free play ON"
		}
		return "Free play OFF"
	default:
		return fmt.Sprintf("Tool: %s", m.Op)
	}
}

func summarizeEvents(events []engine.Event) string {
	if len(events) == 0 {
		return ""
	}
	var casts []string
	fusions, attacks, destroyed, damage, heal := 0, 0, 0, 0, 0
	ended := false
	for _, e := range events {
		switch e.Type {
		case "spell", "trap":
			if e.Text != "" && !slices.Contains(casts, e.Text) {
				casts = append(casts, e.Text)
			}
		case "fusion":
			fusions++
		case "attack":
			attacks++
		case "destroyed":
			if e.Text != "fusion" && e.Text != "replaced" && e.Text != "used" {
				destroyed++
			}
		case "damage":
			damage += e.Amount
		case "heal":
			heal += e.Amount
		case "win", "leaderWin":
			ended = true
		}
	}
	var parts []string
	if len(casts) > 0 {
		parts = append(parts, strings.Join(casts, ", "))
	}
	if fusions > 0 {
		parts = append(parts, fmt.Sprintf("%d fusion", fusions))
	}
	if attacks > 0 {
		parts = append(parts, fmt.Sprintf("%d attack", attacks))
	}
	if destroyed > 0 {
		parts = append(parts, fmt.Sprintf("%d destroyed", destroyed))
	}
	if damage > 0 {
		parts = append(parts, fmt.Sprintf("-%d LP", damage))
	}
	if heal > 0 {
		parts = append(parts, fmt.Sprintf("+%d LP", heal))
	}
	if ended {
		parts = append(parts, "Duel ended")
	}
	if len(parts) > 3 {
		parts = parts[:3]
	}
	return strings.Join(parts, " · ")
}
