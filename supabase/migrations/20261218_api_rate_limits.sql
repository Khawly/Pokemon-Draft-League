-- Fixed-window API rate limits for routes that do outbound work or destructive
-- actions.
--
-- The table is service-role only. The helper returns true while the key is
-- under its limit and false once it is over, so the route can answer 429
-- without exposing the counter to the browser.

CREATE TABLE IF NOT EXISTS public.api_rate_limits (
  key TEXT PRIMARY KEY,
  window_started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  count INTEGER NOT NULL DEFAULT 0 CHECK (count >= 0)
);

ALTER TABLE public.api_rate_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.api_rate_limits FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.api_rate_limits TO service_role;

-- Consumes one unit for p_key in a fixed window. A window that has elapsed
-- resets to one; otherwise the counter increments. Returns whether the caller
-- is still within the limit.
CREATE OR REPLACE FUNCTION public.consume_rate_limit(
  p_key TEXT,
  p_limit INTEGER,
  p_window_seconds INTEGER
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count INTEGER;
BEGIN
  IF p_key IS NULL
     OR length(p_key) = 0
     OR p_limit < 1
     OR p_window_seconds < 1 THEN
    RAISE EXCEPTION 'Invalid rate limit parameters.';
  END IF;

  INSERT INTO public.api_rate_limits (key, window_started_at, count)
  VALUES (p_key, NOW(), 1)
  ON CONFLICT (key) DO UPDATE
    SET count = CASE
          WHEN public.api_rate_limits.window_started_at
               <= NOW() - make_interval(secs => p_window_seconds)
            THEN 1
          ELSE public.api_rate_limits.count + 1
        END,
        window_started_at = CASE
          WHEN public.api_rate_limits.window_started_at
               <= NOW() - make_interval(secs => p_window_seconds)
            THEN NOW()
          ELSE public.api_rate_limits.window_started_at
        END
  RETURNING count INTO v_count;

  RETURN v_count <= p_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_rate_limit(TEXT, INTEGER, INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_rate_limit(TEXT, INTEGER, INTEGER)
  TO service_role;

NOTIFY pgrst, 'reload schema';
