package cardscout

// The card library: every card of the card database, for an administrator
// to browse in the admin portal and pick cards for the scout. Picked cards
// wait in a standby queue (table card_scout_queue) that the scout works
// through before its own list of Synchro monsters.

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"duelistRoses/db"
)

// Where the card database keeps its card images, by card id.
const (
	imageLarge = "https://images.ygoprodeck.com/images/cards/%d.jpg"
	imageSmall = "https://images.ygoprodeck.com/images/cards_small/%d.jpg"
)

// summonOf names the kind of card a card database card is, for the
// suggestion's summon column: "synchro", "fusion", "effect", "spell"...
func summonOf(c *SourceCard) string {
	t := strings.ToLower(c.Type)
	for _, k := range []string{"synchro", "fusion", "ritual", "xyz", "link", "pendulum", "spell", "trap", "token", "normal"} {
		if strings.Contains(t, k) {
			return k
		}
	}
	if strings.Contains(t, "monster") {
		return "effect"
	}
	return "other"
}

// --- the standby queue ----------------------------------------------------------

// Queued is a card waiting for the scout.
type Queued struct {
	Source  SourceCard `json:"source"`
	Note    string     `json:"note"`
	AddedBy string     `json:"addedBy"`
	AddedAt string     `json:"addedAt"`
}

// Queue is the standby queue, first to be scouted first.
func (s *Scout) Queue() ([]Queued, error) {
	rows, err := s.DB.Query(`SELECT source, note, added_by, added_at FROM card_scout_queue ORDER BY added_at, source_id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Queued{}
	for rows.Next() {
		var q Queued
		var src string
		if err := rows.Scan(&src, &q.Note, &q.AddedBy, &q.AddedAt); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(src), &q.Source)
		out = append(out, q)
	}
	return out, rows.Err()
}

func (s *Scout) nextQueued() *Queued {
	q, err := s.Queue()
	if err != nil || len(q) == 0 {
		return nil
	}
	return &q[0]
}

func (s *Scout) queuedNote(id int) string {
	var note string
	_ = s.DB.QueryRow(`SELECT note FROM card_scout_queue WHERE source_id = ?`, id).Scan(&note)
	return note
}

func (s *Scout) unqueue(id int) {
	_, _ = s.DB.Exec(`DELETE FROM card_scout_queue WHERE source_id = ?`, id)
}

// Enqueue puts a card of the card database in the standby queue, with notes
// for Claude (how the administrator wants it to work). Queueing it again
// updates the notes and keeps its place.
func (s *Scout) Enqueue(ctx context.Context, id int, note, by string) error {
	var status string
	err := s.DB.QueryRow(`SELECT status FROM card_suggestions WHERE source_id = ?`, id).Scan(&status)
	if err == nil && status == StatusAccepted {
		return errors.New("that card is already in the game")
	}
	c, err := s.lookup(ctx, id)
	if err != nil {
		return err
	}
	src, _ := json.Marshal(c)
	_, err = s.DB.Exec(`INSERT INTO card_scout_queue (source_id, name, source, note, added_by, added_at) VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT (source_id) DO UPDATE SET note = excluded.note`,
		c.ID, c.Name, string(src), strings.TrimSpace(note), by, db.Time(time.Now()))
	return err
}

// Dequeue takes a card out of the standby queue.
func (s *Scout) Dequeue(id int) error {
	res, err := s.DB.Exec(`DELETE FROM card_scout_queue WHERE source_id = ?`, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return errors.New("that card is not in the queue")
	}
	return nil
}

// lookup is a card of the card database by id: as queued or scouted before,
// else from the database itself.
func (s *Scout) lookup(ctx context.Context, id int) (*SourceCard, error) {
	var raw string
	err := s.DB.QueryRow(`SELECT source FROM card_scout_queue WHERE source_id = ?`, id).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		err = s.DB.QueryRow(`SELECT source FROM card_suggestions WHERE source_id = ? AND summon != ?`, id, SummonUpload).Scan(&raw)
	}
	if err == nil {
		var c SourceCard
		if json.Unmarshal([]byte(raw), &c) == nil && c.ID == id {
			return &c, nil
		}
	}
	return s.src.find(ctx, id)
}

// --- browsing -------------------------------------------------------------------

// LibraryCard is a card of the card database and where it stands here.
type LibraryCard struct {
	SourceCard
	// State is "" (new), "catalog" (a card of that name is in the game),
	// "queued", or the status of its suggestion (pending, accepted...).
	State string `json:"state"`
	// Note is the queue's notes for a queued card.
	Note string `json:"note,omitempty"`
}

// LibraryQuery picks and orders the cards to show.
type LibraryQuery struct {
	// Search matches names (and the card id); with InText, the card text too.
	Search string
	InText bool
	// Kind is "" or one of LibraryKinds.
	Kind string
	// State is "", "new" (not in the game, queued or scouted), "queued",
	// "scouted" (has a suggestion) or "catalog".
	State string
	// Attribute ("DARK"...) and Race (the monster type, "Dragon", or a spell
	// or trap's "Continuous", "Equip"...), "" for any.
	Attribute string
	Race      string
	// LevelMin/LevelMax bound the level (or rank, or link rating); 0 is no
	// bound. AtkMin/DefMin are minimum ATK/DEF (-1 for none).
	LevelMin, LevelMax int
	AtkMin, DefMin     int
	// Sort is "released" (default), "name", "atk", "def" or "level"; Desc
	// reverses it.
	Sort   string
	Desc   bool
	Offset int
	Limit  int
}

// LibraryKinds are the kinds of card the library can be narrowed to.
var LibraryKinds = []string{"normal", "effect", "fusion", "ritual", "synchro", "xyz", "link", "pendulum", "spell", "trap"}

// LibraryPage is one page of matching cards, with the attributes and races
// the whole card database has, for the filters.
type LibraryPage struct {
	Total      int           `json:"total"`
	Cards      []LibraryCard `json:"cards"`
	Attributes []string      `json:"attributes"`
	Races      []string      `json:"races"`
}

// Library is a page of the card database's cards matching q. The first call
// reads the whole database, which takes a while.
func (s *Scout) Library(ctx context.Context, q LibraryQuery) (LibraryPage, error) {
	list, err := s.src.all(ctx)
	if err != nil {
		return LibraryPage{}, err
	}
	if q.Limit <= 0 || q.Limit > 500 {
		q.Limit = 60
	}
	states := map[int]string{}
	if rows, err := s.DB.Query(`SELECT source_id, status FROM card_suggestions WHERE summon != ?`, SummonUpload); err == nil {
		for rows.Next() {
			var id int
			var st string
			if rows.Scan(&id, &st) == nil {
				states[id] = st
			}
		}
		rows.Close()
	}
	notes := map[int]string{}
	if rows, err := s.DB.Query(`SELECT source_id, note FROM card_scout_queue`); err == nil {
		for rows.Next() {
			var id int
			var note string
			if rows.Scan(&id, &note) == nil {
				notes[id] = note
				states[id] = "queued"
			}
		}
		rows.Close()
	}
	names := s.catalogNames()
	search := strings.ToLower(strings.TrimSpace(q.Search))
	stat := func(v *int) int {
		if v == nil {
			return -1
		}
		return *v
	}

	type match struct {
		c     *SourceCard
		state string
	}
	var found []match
	attrs, races := map[string]bool{}, map[string]bool{}
	for i := range list {
		c := &list[i]
		if c.Attribute != "" {
			attrs[c.Attribute] = true
		}
		if c.Race != "" {
			races[c.Race] = true
		}
		state := states[c.ID]
		if state == "" && names[strings.ToLower(c.Name)] {
			state = "catalog"
		}
		switch q.State {
		case "new":
			if state != "" && state != StatusRejected && state != StatusFailed {
				continue
			}
		case "queued", "catalog":
			if state != q.State {
				continue
			}
		case "scouted":
			if state == "" || state == "queued" || state == "catalog" {
				continue
			}
		}
		if search != "" && !strings.Contains(strings.ToLower(c.Name), search) && fmt.Sprint(c.ID) != search &&
			!(q.InText && strings.Contains(strings.ToLower(c.Desc), search)) {
			continue
		}
		if q.Kind != "" && !isKind(c, q.Kind) ||
			q.Attribute != "" && !strings.EqualFold(c.Attribute, q.Attribute) ||
			q.Race != "" && !strings.EqualFold(c.Race, q.Race) ||
			q.LevelMin > 0 && c.Level < q.LevelMin ||
			q.LevelMax > 0 && c.Level > q.LevelMax ||
			q.AtkMin >= 0 && stat(c.Atk) < q.AtkMin ||
			q.DefMin >= 0 && stat(c.Def) < q.DefMin {
			continue
		}
		found = append(found, match{c, state})
	}

	// The list is oldest release first already; other orders keep it as the tie-break.
	var less func(a, b *SourceCard) int
	switch q.Sort {
	case "name":
		less = func(a, b *SourceCard) int { return strings.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name)) }
	case "atk":
		less = func(a, b *SourceCard) int { return stat(a.Atk) - stat(b.Atk) }
	case "def":
		less = func(a, b *SourceCard) int { return stat(a.Def) - stat(b.Def) }
	case "level":
		less = func(a, b *SourceCard) int { return a.Level - b.Level }
	}
	if less != nil {
		slices.SortStableFunc(found, func(a, b match) int { return less(a.c, b.c) })
	}
	if q.Desc {
		slices.Reverse(found)
	}

	page := LibraryPage{Total: len(found), Cards: []LibraryCard{}, Attributes: sortedKeys(attrs), Races: sortedKeys(races)}
	for i := max(q.Offset, 0); i < len(found) && len(page.Cards) < q.Limit; i++ {
		m := found[i]
		page.Cards = append(page.Cards, LibraryCard{SourceCard: *m.c, State: m.state, Note: notes[m.c.ID]})
	}
	return page, nil
}

func sortedKeys(m map[string]bool) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	slices.Sort(out)
	return out
}

func isKind(c *SourceCard, kind string) bool {
	if kind == "effect" {
		return summonOf(c) == "effect"
	}
	return strings.Contains(strings.ToLower(c.Type), kind)
}

// --- card images ----------------------------------------------------------------

var (
	imageMu   sync.Mutex
	imageTick <-chan time.Time
	imageSlot = make(chan struct{}, 4)
)

// Image is the path of card id's picture ("small" or "large"), fetched from
// the card database the first time and kept in Config.ImageDir after: the
// card database asks that its images be stored, not linked to.
func (s *Scout) Image(ctx context.Context, id int, size string) (string, error) {
	if id <= 0 {
		return "", errors.New("no such card")
	}
	pattern := imageSmall
	if size == "large" {
		pattern = imageLarge
	} else {
		size = "small"
	}
	path := filepath.Join(s.Config.ImageDir, size, fmt.Sprintf("%d.jpg", id))
	if _, err := os.Stat(path); err == nil {
		return path, nil
	}

	// A few at a time, and no faster than the card database allows (20 a second).
	select {
	case imageSlot <- struct{}{}:
	case <-ctx.Done():
		return "", ctx.Err()
	}
	defer func() { <-imageSlot }()
	imageMu.Lock()
	if imageTick == nil {
		imageTick = time.NewTicker(80 * time.Millisecond).C
	}
	tick := imageTick
	imageMu.Unlock()
	select {
	case <-tick:
	case <-ctx.Done():
		return "", ctx.Err()
	}
	if _, err := os.Stat(path); err == nil {
		return path, nil // fetched while this one waited
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, fmt.Sprintf(pattern, id), nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", userAgent)
	resp, err := s.src.client.Do(req)
	if err != nil {
		return "", fmt.Errorf("card image: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("card image: the card database answered %s", resp.Status)
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return "", err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), "img-*")
	if err != nil {
		return "", err
	}
	_, err = io.Copy(tmp, io.LimitReader(resp.Body, 8<<20))
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Rename(tmp.Name(), path)
	}
	if err != nil {
		os.Remove(tmp.Name())
		return "", err
	}
	return path, nil
}
