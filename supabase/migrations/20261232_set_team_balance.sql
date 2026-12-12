-- Sets a team's token balance to an exact figure instead of applying a delta.
--
-- The Members page edits a balance in place and saves the visible number. Writing
-- the signed difference meant the page had to remember the balance it loaded, and
-- any adjustment made in another tab between that load and the save was counted
-- twice. This RPC takes the target and derives the difference from the live
-- ledger, so concurrent changes are absorbed rather than duplicated.
--
-- The ledger row keeps the same `token_adjustment` vocabulary, so every salary
-- read and the Members Settings token history pick it up unchanged.

DROP FUNCTION IF EXISTS public.adjust_team_tokens(UUID, UUID, UUID, INTEGER, TEXT);

-- Sets one member's live token balance for a season.
--
-- Owner-only. Computes the current balance from the season's budget minus the
-- team's ledger sum, then writes the difference as a single `transactions` row
-- (negative cost_delta for a credit, positive for a debit). No row is written
-- when the target already matches, and a negative target is rejected.
--
-- @param p_league_id - League whose owner is setting the balance.
-- @param p_season_id - Season the team belongs to.
-- @param p_user_id - The member whose team balance is set.
-- @param p_target_balance - The exact balance to leave the team with, 0 or more.
CREATE OR REPLACE FUNCTION public.set_team_balance(
  p_league_id UUID,
  p_season_id UUID,
  p_user_id UUID,
  p_target_balance INTEGER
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
  v_delta INTEGER;
BEGIN
  IF NOT public.is_league_owner(p_league_id) THEN
    RAISE EXCEPTION 'Only the league owner can set a team balance.';
  END IF;

  IF p_target_balance IS NULL OR p_target_balance < 0 THEN
    RAISE EXCEPTION 'A token balance must be zero or more.';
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

  -- Every team starts from the league's total token salary.
  SELECT COALESCE(ls.total_token_salary, 0)
  INTO v_budget
  FROM public.teams t
  JOIN public.league_settings ls ON ls.season_id = t.season_id
  WHERE t.id = v_team_id;

  SELECT COALESCE(SUM(tx.cost_delta), 0)
  INTO v_spent
  FROM public.transactions tx
  WHERE tx.team_id = v_team_id;

  v_balance := COALESCE(v_budget, 0) - v_spent;
  v_delta := p_target_balance - v_balance;

  IF v_delta = 0 THEN
    RETURN;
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
    ABS(v_delta),
    -v_delta,
    CASE WHEN v_delta > 0 THEN 'Balance credit' ELSE 'Balance debit' END,
    'token_adjustment'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.set_team_balance(UUID, UUID, UUID, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_team_balance(UUID, UUID, UUID, INTEGER) TO authenticated;

NOTIFY pgrst, 'reload schema';
