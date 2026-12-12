-- Token balances on Members Settings: bonus token grants and a salary lock.
--
-- The Members table used to show each member's total token salary, an owner-editable
-- budget that the guard in 20261130 only stopped from dropping below what had already
-- been spent. Two things were wrong with that as the headline number:
--
--   1. A budget is a starting figure, not what a member can spend today. Weekly
--      allowances and releases credit the ledger, while picks, pickups, fees, and
--      token trades spend it, so the live balance is budget minus the ledger sum.
--   2. The salary itself is a pre-season figure. It is fixed once the draft starts,
--      which is what the re-issued update_team_salary_for_season below enforces.
--
-- Owners still need a way to move a balance mid-season, so add_team_tokens records a
-- negative cost_delta in the same ledger every salary read already sums. That means
-- the draft, pickup, trade, teams, and Pokémon pages see the grant without any change
-- to their accounting, exactly like the weekly allowance rows in 20261187.

-- -------- ledger vocabulary --------

-- A pure token credit granted by the league owner, distinct from the weekly
-- allowance so the transaction history can label it honestly.
ALTER TABLE public.transactions
  DROP CONSTRAINT IF EXISTS transactions_action_check;

ALTER TABLE public.transactions
  ADD CONSTRAINT transactions_action_check
  CHECK (action IN (
    'added',
    'dropped',
    'trade_in',
    'trade_out',
    'token_transfer',
    'weekly_allowance',
    'token_bonus'
  ));

ALTER TABLE public.transactions
  DROP CONSTRAINT IF EXISTS transactions_source_check;

ALTER TABLE public.transactions
  ADD CONSTRAINT transactions_source_check
  CHECK (source IN (
    'draft_pick',
    'free_agent_pickup',
    'trade',
    'release',
    'weekly_allowance',
    'token_bonus'
  ));

-- -------- bonus token grant --------

-- Credits bonus tokens to one member's team balance for a season.
--
-- Writes a `transactions` row with cost_delta = -p_amount, which is how every salary
-- read in the app accumulates a balance. The row carries no Pokémon, matching the
-- allowance and token-trade rows. Owner-only and idempotent per click: each call is
-- one grant, so two identical calls credit twice.
--
-- @param p_league_id - League whose owner is making the grant.
-- @param p_season_id - Season the team belongs to.
-- @param p_user_id - The member whose team is credited.
-- @param p_amount - Whole number of tokens to add, 1 to 1000.
-- @param p_note - Optional note stored on the ledger row.
CREATE OR REPLACE FUNCTION public.add_team_tokens(
  p_league_id UUID,
  p_season_id UUID,
  p_user_id UUID,
  p_amount INTEGER,
  p_note TEXT DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_team_id UUID;
BEGIN
  IF NOT public.is_league_owner(p_league_id) THEN
    RAISE EXCEPTION 'Only the league owner can add tokens to a team.';
  END IF;

  IF p_amount IS NULL OR p_amount <= 0 OR p_amount > 1000 THEN
    RAISE EXCEPTION 'Tokens added must be a whole number between 1 and 1000.';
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

  /*
   * The ledger row needs a team. Teams are created by the draft, so a grant before
   * the draft starts has nowhere to land; the page hides the control until then.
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
    'token_bonus',
    p_amount,
    -p_amount,
    COALESCE(NULLIF(btrim(p_note), ''), 'Bonus tokens'),
    'token_bonus'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.add_team_tokens(UUID, UUID, UUID, INTEGER, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.add_team_tokens(UUID, UUID, UUID, INTEGER, TEXT) TO authenticated;

-- -------- salary lock --------

-- Re-issues the season-scoped salary write with a pre-draft gate.
--
-- Everything else is unchanged from 20261187: the previous effective salary is
-- recorded in member_salary_edits, only the current season updates the
-- league_members template, and the owning team rows move together. The new check
-- refuses the write once the season leaves `draft_pending`, because a budget set
-- after the draft has started is no longer a starting figure and the guard in
-- 20261130 cannot make a mid-season reduction safe for a team already over it.
CREATE OR REPLACE FUNCTION public.update_team_salary_for_season(
  p_league_id UUID,
  p_season_id UUID,
  p_user_id UUID,
  p_total_token_salary INTEGER
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_is_current_season BOOLEAN;
  v_previous_salary INTEGER;
  v_has_team BOOLEAN;
  v_season_status TEXT;
  v_changed_by UUID := auth.uid();
BEGIN
  IF NOT public.is_league_owner(p_league_id) THEN
    RAISE EXCEPTION 'Only the league owner can update team token salaries.';
  END IF;

  SELECT s.status INTO v_season_status
  FROM public.seasons s
  WHERE s.id = p_season_id AND s.league_id = p_league_id;

  IF v_season_status IS NULL THEN
    RAISE EXCEPTION 'That season does not belong to this league.';
  END IF;

  IF v_season_status IS DISTINCT FROM 'draft_pending' THEN
    RAISE EXCEPTION 'Total token salary can only be changed before the draft starts.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.league_settings ls
    WHERE ls.season_id = p_season_id
      AND ls.allow_per_team_salary = TRUE
  ) THEN
    RAISE EXCEPTION 'Per-team token salaries are not enabled for that season.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.league_members lm
    WHERE lm.league_id = p_league_id
      AND lm.user_id = p_user_id
      AND lm.is_active = TRUE
  ) THEN
    RAISE EXCEPTION 'This league has no active member with that user id.';
  END IF;

  IF p_total_token_salary IS NULL OR p_total_token_salary < 0 THEN
    RAISE EXCEPTION 'Total token salary must be a non-negative whole number.';
  END IF;

  /*
   * league_members.total_token_salary is the template the next season copies
   * from. Only the current season may update it; editing a past season must not
   * change what a future draft starts with.
   */
  SELECT s.id = (
    SELECT s2.id FROM public.seasons s2
    WHERE s2.league_id = p_league_id
    ORDER BY s2.season_number DESC
    LIMIT 1
  )
  INTO v_is_current_season
  FROM public.seasons s
  WHERE s.id = p_season_id;

  -- What the page shows today: the season override when one is set, otherwise
  -- the season's league default.
  SELECT t.total_salary_override INTO v_previous_salary
  FROM public.teams t
  WHERE t.league_id = p_league_id
    AND t.season_id = p_season_id
    AND t.owner_user_id = p_user_id
  ORDER BY t.id
  LIMIT 1;

  v_has_team := FOUND;

  IF v_previous_salary IS NULL THEN
    SELECT ls.total_token_salary INTO v_previous_salary
    FROM public.league_settings ls
    WHERE ls.season_id = p_season_id;
  END IF;

  IF (v_has_team OR v_is_current_season)
     AND v_previous_salary IS DISTINCT FROM p_total_token_salary THEN
    INSERT INTO public.member_salary_edits (
      league_id,
      season_id,
      user_id,
      previous_salary,
      new_salary,
      changed_by
    )
    VALUES (
      p_league_id,
      p_season_id,
      p_user_id,
      v_previous_salary,
      p_total_token_salary,
      v_changed_by
    );
  END IF;

  UPDATE public.teams t
  SET total_salary_override = p_total_token_salary
  WHERE t.league_id = p_league_id
    AND t.season_id = p_season_id
    AND t.owner_user_id = p_user_id;

  IF v_is_current_season THEN
    UPDATE public.league_members lm
    SET total_token_salary = p_total_token_salary
    WHERE lm.league_id = p_league_id
      AND lm.user_id = p_user_id;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.update_team_salary_for_season(UUID, UUID, UUID, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.update_team_salary_for_season(UUID, UUID, UUID, INTEGER) TO authenticated;

NOTIFY pgrst, 'reload schema';
