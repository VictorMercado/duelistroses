package cardscout

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

const libraryJSON = `{"data":[
 {"id":10,"name":"Old Dragon","type":"Normal Monster","race":"Dragon","attribute":"WIND","level":4,"atk":1200,"def":1000,"misc_info":[{"tcg_date":"2002-03-08"}]},
 {"id":20,"name":"Pot of Plenty","type":"Spell Card","race":"Normal","misc_info":[{"tcg_date":"2004-01-01"}]},
 {"id":30,"name":"Ritual of Light","type":"Spell Card","race":"Ritual","misc_info":[{"tcg_date":"2005-01-01"}]},
 {"id":40,"name":"Fused Dragon","type":"Fusion Monster","race":"Dragon","level":8,"atk":3000,"def":2500,"misc_info":[{"tcg_date":"2006-01-01"}]}
]}`

func TestLibraryAndQueue(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte(libraryJSON)) }))
	defer srv.Close()
	s, _ := newScout(t)
	s.src = newSource(srv.URL)
	ctx := context.Background()

	page, err := s.Library(ctx, LibraryQuery{AtkMin: -1, DefMin: -1})
	if err != nil {
		t.Fatal(err)
	}
	if page.Total != 4 || page.Cards[0].Name != "Old Dragon" {
		t.Fatalf("library: %+v", page)
	}
	if page, _ = s.Library(ctx, LibraryQuery{Kind: "fusion", AtkMin: -1, DefMin: -1}); page.Total != 1 || page.Cards[0].ID != 40 {
		t.Errorf("fusion filter: %+v", page)
	}
	if page, _ = s.Library(ctx, LibraryQuery{Search: "dragon", Desc: true, AtkMin: -1, DefMin: -1}); page.Total != 2 || page.Cards[0].ID != 40 {
		t.Errorf("search, newest first: %+v", page)
	}

	if page, _ = s.Library(ctx, LibraryQuery{Sort: "atk", Desc: true, AtkMin: 1300, DefMin: -1}); page.Total != 1 || page.Cards[0].ID != 40 || len(page.Races) == 0 {
		t.Errorf("ATK filter and sort: %+v", page)
	}
	if page, _ = s.Library(ctx, LibraryQuery{Race: "dragon", LevelMax: 4, AtkMin: -1, DefMin: -1}); page.Total != 1 || page.Cards[0].ID != 10 {
		t.Errorf("race and level filter: %+v", page)
	}
	if err := s.Enqueue(ctx, 30, "keep it a ritual", "admin"); err != nil {
		t.Fatal(err)
	}
	if err := s.Enqueue(ctx, 20, "", "admin"); err != nil {
		t.Fatal(err)
	}
	q := s.nextQueued()
	if q == nil || q.Source.ID != 30 || q.Note != "keep it a ritual" {
		t.Fatalf("first queued: %+v", q)
	}
	if kindOf(&q.Source) != "ritual" || briefFor(&q.Source) != libraryBrief {
		t.Errorf("a queued Ritual Spell is adapted as a ritual")
	}
	if page, _ = s.Library(ctx, LibraryQuery{State: "queued", AtkMin: -1, DefMin: -1}); page.Total != 2 || page.Cards[1].Note == "" {
		t.Errorf("queued filter: %+v", page)
	}
	if st := s.Status(); st.Queued != 2 {
		t.Errorf("status queued = %d", st.Queued)
	}
	if err := s.Dequeue(30); err != nil {
		t.Fatal(err)
	}
	if q := s.nextQueued(); q == nil || q.Source.ID != 20 {
		t.Errorf("after dequeue: %+v", q)
	}
	if err := s.Dequeue(30); err == nil {
		t.Error("dequeuing twice should fail")
	}
}
