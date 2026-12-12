-- Token balance adjustments in both directions, replacing the credit-only grant.
--
-- The Members page edits a balance in place with a number input, so one write has
-- to cover both raising and lowering it. `add_team_tokens` could only credit, and
-- its `token_bonus` vocabulary was a poor fit for a debit, so this replaces it with
-- `adjust_team_tokens`, which takes a signed delta and records the matching ledger
-- row. Nothing has written `token_bonus` outside local verification, but the value
-- is carried over below so no row can be orphaned by the constraint swap.
--
-- A decrement is refused when it would take the balance below zero. The ledger is
-- the same one every other page sums, so the adjusted figure is immediately what
-- the draft, pickup, and trade guards enforce.

-- -------- ledger vocabulary --------

ALTER TABLE public.transactions
  DROP CONSTRAINT IF EXISTS transactions_action_check;

ALTER TABLE public.transactions
  DROP CONSTRAINT IF EXISTS transactions_source_check;

UPDATE public.transactions
SET action = 'token_adjustment',
    source = 'token_adjustment'
WHERE action = 'token_bonus'
   OR source = 'token_bonus';

ALTER TABLE public.transactions
  ADD CONSTRAINT transactions_action_check
  CHECK (action IN (
    'added',
    'dropped',
    'trade_in',
    'trade_out',
    'token_transfer',
    'weekly_allowance',
    'token_adjustment'
  ));

ALTER TABLE public.transactions
  ADD CONSTRAINT transactions_source_check
  CHECK (source IN (
    'draft_pick',
    'free_agent_pickup',
    'trade',
    'release',
    'weekly_allowance',
    'token_adjustment'
  ));

-- The credit-only grant never had a second caller; the signed adjustment replaces it.
DROP FUNCTION IF EXISTS public.add_team_tokens(UUID, UUID, UUID, INTEGER, TEXT);

-- -------- signed adjustment --------

-- Raises or lowers one member's live token balance for a season.
--
-- Writes a `transactions` row with cost_delta = -p_delta, so a positive delta is a
-- credit (negative cost) and a negative delta is a debit (positive cost), matching
-- how every salary read accumulates a balance. Owner-only. The row carries no
-- Pokémon, like the weekly allowance and token-trade rows.
--
-- @param p_league_id - League whose owner is making the adjustment.
-- @param p_season_id - Season the team belongs to.
-- @param p_user_id - The member whose team balance moves.
-- @param p_delta - Signed whole number of tokens, -1000 to 1000, not zero.
-- @param p_note - Optional note stored on the ledger row.
CREATE OR REPLACE FUNCTION public.adjust_team_tokens(
  p_league_id UUID,
  p_season_id UUID,
  p_user_id UUID,
  p_delta INTEGER,
  p_note TEXT DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_team_id UUID;
  v_budget INTEGER;
  v_spent INTEGER;
  v_balance INTEGER;
BEGIN
  IF NOT public.is_league_owner(p_league_id) THEN
    RAISE EXCEPTION 'Only the league owner can adjust a team balance.';
  END IF;

  IF p_delta IS NULL OR p_delta = 0 OR p_delta < -1000 OR p_delta > 1000 THEN
    RAISE EXCEPTION 'Token adjustments must be between -1000 and 1000 tokens and cannot be zero.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.seasons s
    WHERE s.id = p_season_id AND s.league_id = p_league_id
  ) THEN
    RAISE EXCEPTION 'That season does not belong to this league.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.league_members lm
    WHERE lm.league_id = p_league_id
      AND lm.user_id = p_user_id
      AND lm.is_active = TRUE
  ) THEN
    RAISE EXCEPTION 'This league has no active member with that user id.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.league_settings ls
    WHERE ls.season_id = p_season_id
      AND ls.enable_pokemon_costs = TRUE
  ) THEN
    RAISE EXCEPTION 'Token costs are not enabled for that season.';
  END IF;

  /*
   * The ledger row needs a team. Teams are created by the draft, so an adjustment
   * before the draft starts has nowhere to land; the page hides the input until
   * then and only offers the starting salary.
   */
  SELECT t.id INTO v_team_id
  FROM public.teams t
  WHERE t.league_id = p_league_id
    AND t.season_id = p_season_id
    AND t.owner_user_id = p_user_id
  ORDER BY t.id
  LIMIT 1;

  IF v_team_id IS NULL THEN
    RAISE EXCEPTION 'This member has no team in that season yet.';
  END IF;

  -- The same balance every page computes: budget minus the team's ledger sum.
  SELECT
    CASE
      WHEN ls.allow_per_team_salary AND t.total_salary_override IS NOT NULL
        THEN t.total_salary_override
      ELSE COALESCE(ls.total_token_salary, 0)
    END
  INTO v_budget
  FROM public.teams t
  JOIN public.league_settings ls ON ls.season_id = t.season_id
  WHERE t.id = v_team_id;

  SELECT COALESCE(SUM(tx.cost_delta), 0)
  INTO v_spent
  FROM public.transactions tx
  WHERE tx.team_id = v_team_id;

  v_balance := COALESCE(v_budget, 0) - v_spent;

  IF v_balance + p_delta < 0 THEN
    RAISE EXCEPTION 'A token balance cannot go below zero.';
  END IF;

  INSERT INTO public.transactions (
    league_id,
    season_id,
    user_id,
    team_id,
    pokemon_id,
    action,
    quantity,
    cost_delta,
    note,
    source
  )
  VALUES (
    p_league_id,
    p_season_id,
    p_user_id,
    v_team_id,
    NULL,
    'token_adjustment',
    ABS(p_delta),
    -p_delta,
    COALESCE(
      NULLIF(btrim(p_note), ''),
      CASE WHEN p_delta > 0 THEN 'Balance credit' ELSE 'Balance debit' END
    ),
    'token_adjustment'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.adjust_team_tokens(UUID, UUID, UUID, INTEGER, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.adjust_team_tokens(UUID, UUID, UUID, INTEGER, TEXT) TO authenticated;

NOTIFY pgrst, 'reload schema';
