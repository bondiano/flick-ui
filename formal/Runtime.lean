import Std

namespace UI

/- A trace records only messages and starts. Observations are collected separately
   by the live interpreter and recomputed by the player. -/
variable {M E C : Type}

structure Entry (E C : Type) where
  msg : E
  starts : List C
  deriving BEq

def record (update : M → E → M × List C) (m : M) :
    List E → List (Entry E C) × List (M × List C)
  | [] => ([], [])
  | e :: es =>
    let (next, commands) := update m e
    let (log, states) := record update next es
    (⟨e, commands⟩ :: log, (next, commands) :: states)

def replay (update : M → E → M × List C) (m : M) :
    List (Entry E C) → List (M × List C)
  | [] => []
  | e :: es =>
    let next := update m e.msg
    next :: replay update next.1 es

theorem replay_deterministic (update : M → E → M × List C) (m : M) (es : List E) :
    replay update m (record update m es).1 = (record update m es).2 := by
  induction es generalizing m with
  | nil => rfl
  | cons e es ih => simp [record, replay, ih]

inductive Policy where
  | exhaust | latest | queue (n : Nat) | concurrent (n : Nat)
  deriving BEq, Repr

inductive Op where
  | submit (value : Nat) | finish (index : Nat) | close
  deriving BEq

/- One lane belongs to one (instance, command). A completion addresses an
   active request by position. Positions outside the live list have no effect. -/
structure Lane where
  running : List Nat := []
  waiting : List Nat := []
  starts : List Nat := []
  overflow : Nat := 0
  cancelled : List Nat := []
  closed : Bool := false
  deriving BEq

def Lane.start (s : Lane) (x : Nat) :=
  { s with running := s.running ++ [x], starts := s.starts ++ [x] }

def Lane.reject (s : Lane) := { s with overflow := s.overflow + 1 }

def submit (p : Policy) (s : Lane) (x : Nat) : Lane :=
  match p with
  | .exhaust => if s.running.isEmpty then s.start x else s
  | .latest => { s with running := [], cancelled := s.cancelled ++ s.running }.start x
  | .concurrent n => if s.running.length < n then s.start x else s.reject
  | .queue n =>
    if s.running.isEmpty then s.start x
    else if s.waiting.length < n then { s with waiting := s.waiting ++ [x] }
    else s.reject

def step (p : Policy) (s : Lane) (op : Op) : Lane :=
  if s.closed then s else
  match op with
  | .submit x => submit p s x
  | .finish index =>
    if index < s.running.length then
      let rest := s.running.eraseIdx index
      match s.waiting with
      | [] => { s with running := rest }
      | x :: xs => { s with running := rest, waiting := xs }.start x
    else s
  | .close => { s with running := [], waiting := [], closed := true,
                       cancelled := s.cancelled ++ s.running }

def bounds : Policy → Nat × Nat
  | .exhaust | .latest => (1, 0)
  | .queue n => (1, n)
  | .concurrent n => (n, 0)

def Bounded (p : Policy) (s : Lane) :=
  s.running.length ≤ (bounds p).1 ∧ s.waiting.length ≤ (bounds p).2

theorem step_bounded (p : Policy) (s : Lane) (op : Op) (h : Bounded p s) :
    Bounded p (step p s op) := by
  unfold step
  split
  · exact h
  cases op with
  | close => simp [Bounded]
  | finish index =>
    simp only
    split
    · rename_i live
      simp only [Bounded] at *
      cases hw : s.waiting <;> simp_all [Lane.start, List.length_eraseIdx_of_lt live] <;> omega
    · exact h
  | submit x =>
    cases p <;> simp [Bounded, bounds, submit, Lane.start, Lane.reject] at *
    all_goals (repeat' split) <;> simp_all <;> omega

theorem policy_bounds (p : Policy) (ops : List Op) :
    Bounded p (ops.foldl (step p) {}) := by
  suffices ∀ s, Bounded p s → Bounded p (ops.foldl (step p) s) from
    this {} (by simp [Bounded])
  induction ops with
  | nil => exact fun _ h => h
  | cons op _ ih => exact fun s h => ih _ (step_bounded p s op h)

/- A slot holds one observable value, which may itself be a keyed child
   list. A missing write reuses the old slot. The edit list sets the final arity. -/
variable {α : Type}

def edits [DecidableEq α] : List α → List α → List (Option α)
  | _, [] => []
  | [], y :: ys => some y :: edits [] ys
  | x :: xs, y :: ys => (if x = y then none else some y) :: edits xs ys

def applyEdits : List α → List (Option α) → List α
  | _, [] => []
  | [], none :: changes => applyEdits [] changes
  | [], some y :: changes => y :: applyEdits [] changes
  | x :: xs, write :: changes => write.getD x :: applyEdits xs changes

def patch [DecidableEq α] (old fresh : List α) := applyEdits old (edits old fresh)

theorem hole_consistency [DecidableEq α] (old fresh : List α) :
    patch old fresh = fresh := by
  unfold patch
  induction fresh generalizing old with
  | nil => simp [edits, applyEdits]
  | cons y ys ih =>
    cases old with
    | nil => simp [edits, applyEdits, ih]
    | cons x xs => by_cases h : x = y <;> simp [edits, applyEdits, h, ih]

abbrev Path := List String

inductive Exit where
  | close | mismatch | failure
  deriving BEq

/- Keys are local to an attachment. Repeated registration of the same key
   does not push a second cleanup. A fresh attachment receives its own scope. -/
structure Scope where
  stack : List String := []
  unique : stack.Nodup := by decide
  ended : Option Exit := none

def acquire (s : Scope) (key : String) : Scope :=
  if s.ended.isSome then s else
  if h : key ∈ s.stack then s else
  ⟨key :: s.stack, List.nodup_cons.mpr ⟨h, s.unique⟩, none⟩

def release (s : Scope) (reason : Exit) : Scope × List String :=
  (⟨[], by decide, some reason⟩, s.stack)

theorem release_once (s : Scope) (reason again : Exit) (id : String) :
    (release s reason).2.count id = (if id ∈ s.stack then 1 else 0) ∧
    (release (release s reason).1 again).2 = [] := by
  exact ⟨List.nodup_iff_count_eq_ite.mp s.unique id, rfl⟩

theorem release_acquired (keys : List String) (reason : Exit) (id : String) :
    (release (keys.foldl acquire {}) reason).2.count id = (if id ∈ keys then 1 else 0) := by
  have membership : ∀ s : Scope, s.ended = none →
      (id ∈ (keys.foldl acquire s).stack ↔ id ∈ keys ∨ id ∈ s.stack) := by
    induction keys with
    | nil => simp
    | cons k ks ih =>
      intro s openScope
      simp only [List.foldl_cons, List.mem_cons]
      rw [ih _ (by simp [acquire, openScope]; split <;> simp [openScope])]
      simp [acquire, openScope]
      split <;> grind
  rw [(release_once _ reason .close id).1]
  simp [membership {} rfl]

inductive Msg where
  | click | reset | resolved (index : Nat)
  deriving BEq

structure Instance where
  path : Path
  count : Nat := 0
  prop : Nat := 0
  queue : List Msg := []
  sources : List String := []
  jobs : Lane := {}
  nextSource : Nat := 0
  delivered : Nat := 0
  writes : Nat := 0
  committed : Bool := true
  deriving BEq

def post (s : Instance) (e : Msg) :=
  if s.committed then { s with queue := s.queue ++ [e] } else s

def update (p : Policy) (s : Instance) (e : Msg) : Instance × List Nat :=
  let n := if e == .click then s.count + 1 else 0
  let jobs := match e with
    | .click => step p s.jobs (.submit n)
    | .reset => s.jobs
    | .resolved index => step p s.jobs (.finish index)
  let nextSource := if n > 0 && s.count == 0 then s.nextSource + 1 else s.nextSource
  let next := { s with count := n, jobs, nextSource, delivered := s.delivered + 1,
                        writes := s.writes + (if n == s.count then 0 else 1) }
  (next, jobs.starts.drop s.jobs.starts.length)

def deliver (p : Policy) (s : Instance) : Instance :=
  match s.queue with
  | [] => s
  | msg :: rest => (update p { s with queue := rest } msg).1

def stop (s : Instance) : Instance :=
  { s with committed := false, sources := [], queue := [], jobs := step .exhaust s.jobs .close }

def subscribe (s : Instance) (keys : List String) : Instance × List String × List String :=
  let next := keys.eraseDups
  ({ s with sources := next }, next.filter (· ∉ s.sources), s.sources.filter (· ∉ next))

def send (rows : List Instance) (path : Path) (msg : Msg) :=
  rows.map fun row => if row.path == path then post row msg else row

def reconcile (rows : List Instance) (props : List (Path × Nat)) :=
  let live := props.map fun (path, prop) =>
    let row := (rows.find? (fun (item : Instance) => item.path == path)).getD { path }
    { row with prop, writes := row.writes + (if prop == row.prop then 0 else 1) }
  let removed := rows.filter fun row => !live.any (·.path == row.path)
  (live, removed.map stop)

abbrev Stores := List (Path × Nat)

def nearest (stores : Stores) (path : Path) : Option (Path × Nat) :=
  let visible := stores.filter fun (parent, _) => parent.isPrefixOf path
  (visible.mergeSort (fun a b => a.1.length >= b.1.length)).head?

def added (stores : Stores) (path : Path) : Stores :=
  match nearest stores path with
  | none => stores
  | some (owner, _) => stores.map fun (p, n) => (p, if p == owner then n + 1 else n)

structure Root where
  state : Instance
  scope : Scope
  releases : List String := []
  errors : List Exit := []
  stream : Bool := true
  pending : Bool := false
  restarts : Nat := 0

def teardown (r : Root) (why : Exit) : Root :=
  let (scope, released) := release r.scope why
  { r with scope, state := stop r.state, releases := r.releases ++ released,
           errors := if why == .close then r.errors else r.errors ++ [why], stream := false }

def mount (path : Path) (snapshot : Option Nat) : Root :=
  { state := { path, count := snapshot.getD 0 },
    scope := ["scope", "node", "binding"].foldl acquire {} }

def replace (r : Root) : Root :=
  let stopped := teardown r .mismatch
  let fresh := mount r.state.path (some r.state.count)
  { stopped with state := fresh.state, scope := fresh.scope,
                 restarts := r.restarts + (if r.pending then 1 else 0), pending := false }

def chunk (r : Root) (changes : List (Option Nat)) : Root :=
  if !r.stream then r else
  match changes.mapM id with
  | none => { r with stream := false, pending := false,
                     restarts := r.restarts + (if r.pending then 1 else 0) }
  | some values => { r with state := { r.state with count := values.getLast?.getD r.state.count } }

end UI
