import Runtime
open UI

def check (name : String) (ok : Bool) : IO Unit := do
  unless ok do throw (IO.userError s!"model failed: {name}")

def counter : IO Unit := do
  let root := mount ["Counter"] none
  let s := root.state
  let one := deliver .exhaust (post s .click)
  let ended := teardown { root with state := one } .close
  check "counter" (s.count == 0 && s.delivered == 0 && root.scope.stack.count "binding" == 1 &&
    one.count == 1 && one.writes == 1 && one.delivered == 1 && ended.scope.stack.isEmpty)
  let again := deliver .exhaust (post one .click)
  check "busy click" (again.count == 2 && again.jobs.starts == [1])
  let events := [Msg.click, .click, .click, .resolved 0]
  let (log, states) := record (update .exhaust) s events
  check "replay" (replay (update .exhaust) s log == states &&
    states.map (fun x => x.1.count) == [1, 2, 3, 0] && log.map (·.starts) == [[1], [], [], []])

def rows : IO Unit := do
  let a := ["List", "Row[a]"]
  let b := ["List", "Row[b]"]
  let c := ["List", "Row[c]"]
  let initial := (reconcile [] [(a, 0), (b, 0)]).1
  let clicked := (send initial a .click).map (deliver .exhaust)
  let (row, started, _) := subscribe (clicked.headD { path := a }) ["timer", "url"]
  let (same, extra, removed) := subscribe row ["url", "url", "socket"]
  check "keyed subscriptions" (started == ["timer", "url"] && extra == ["socket"] &&
    removed == ["timer"] && same.sources == ["url", "socket"])
  let moved := (reconcile (same :: clicked.tail) [(b, 0), (a, 0)]).1
  let changed := (reconcile moved [(b, 0), (a, 1)]).1
  let (fresh, stale) := reconcile changed [(b, 0), (c, 0)]
  check "keyed rows" (moved.map (·.count) == [0, 1] && moved.map (·.writes) == [0, 1] &&
    changed.map (·.count) == [0, 1] && changed.map (·.writes) == [0, 2] &&
    fresh.map (·.count) == [0, 0] && stale.length == 1 && stale.all fun s =>
      s.sources.isEmpty && s.jobs.running.isEmpty && s.jobs.cancelled == [1])

def cart : IO Unit := do
  let shop := ["Shop"]
  let left := shop ++ ["Header"]
  let right := shop ++ ["Catalog"]
  let providers : Stores := [(shop, 0), (right ++ ["Demo"], 7)]
  let stores := added providers right
  let view := fun (db : Stores) => [nearest db left, nearest db right, nearest db ["Outside"]]
  let scope := acquire {} "Shop/Cart"
  let (closed, releases) := release scope .close
  check "cart" (((edits (view providers) (view stores)).filterMap id).length == 2 &&
    patch (view providers) (view stores) == [some (shop, 1), some (shop, 1), none] &&
    (nearest stores (right ++ ["Demo", "Detail"])).map Prod.snd == some 7 &&
    releases == ["Shop/Cart"] && (release closed .close).2.isEmpty)

def lifecycle : IO Unit := do
  let a := replace { (mount ["A"] (some 5)) with pending := true }
  let b := mount ["B"] (some 9)
  check "hydrate" (a.errors == [.mismatch] && a.releases == ["binding", "node", "scope"] &&
    a.scope.stack.count "binding" == 1 && a.state.count == 5 && b.state.count == 9 &&
    (deliver .exhaust (post a.state .click)).count == 6 && (mount ["A"] none).state.count == 0)
  let late := chunk a [some 11]
  let invalid := chunk { b with pending := true } [some 11, none]
  check "stream replacement" (a.restarts == 1 && late.state.count == 5 &&
    invalid.state.count == 9 && !invalid.stream && invalid.restarts == 1)
  let early := post { path := ["A"], committed := false } .click
  let failed := teardown { state := early, scope := ["scope", "node"].foldl acquire {} } .failure
  check "failed mount" (early.queue.isEmpty && failed.state.delivered == 0 &&
    failed.errors == [.failure] && failed.releases == ["node", "scope"])
  let busy := post (deliver .exhaust (post b.state .click)) .click
  let closed := teardown { b with state := busy, scope := acquire b.scope "run" } .close
  let twice := teardown closed .close
  check "close" (twice.state.delivered == 1 && twice.state.queue.isEmpty &&
    twice.state.jobs.cancelled == [10] && twice.releases == ["run", "binding", "node", "scope"] &&
    twice.releases == closed.releases)

def drive (p : Policy) (s : Instance) (op : Char) : Instance :=
  match op with
  | 'i' => deliver p (post s .click)
  | 'r' => deliver p (post s .reset)
  | 'f' => if s.jobs.running.isEmpty then s else deliver p (post s (.resolved 0))
  | 'b' => if s.jobs.running.isEmpty then s
           else deliver p (post s (.resolved (s.jobs.running.length - 1)))
  | 'c' => stop s
  | 's' => if s.count > 0 && s.nextSource == 1 then deliver p (post s .reset) else s
  | _ => s

def csv (xs : List Nat) := String.intercalate "," (xs.map toString)

def observe (input : String) : IO Unit := do
  let key :: ops := input.toList | throw (IO.userError "missing policy")
  let p := match key with
    | 'e' => Policy.exhaust
    | 'l' => .latest
    | 'q' => .queue 2
    | 'p' => .concurrent 2
    | 'z' => .queue 0
    | _ => .concurrent 0
  let s := ops.foldl (drive p) { path := ["Counter"] }
  let bindings := if s.committed then 2 else 0
  let source := if s.committed && s.count > 0 then toString (s.nextSource - 1) else ""
  IO.println (String.intercalate "/" [input, toString s.count, toString s.delivered,
    toString s.writes, toString bindings, csv s.jobs.starts, csv s.jobs.running,
    csv s.jobs.waiting, toString s.jobs.overflow, source])

def main (args : List String) : IO Unit := do
  if args.isEmpty then
    counter
    rows
    cart
    lifecycle
    IO.println "5 acceptance examples and 4 lifecycle transitions passed"
  else
    args.forM observe
