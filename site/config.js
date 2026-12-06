// Where the shared sheet lives. The publishable key is meant to be public: the database only
// allows calls to functions that check the caller is a signed-in member. Never put a secret key here.
export const SUPABASE_URL = 'https://xapesknbkuygjreldojp.supabase.co';
export const SUPABASE_KEY = 'sb_publishable_SBYrnIHKDOE-8hHnsacmJQ_kfMNPXkZ';

export const MAX_BUSINESS_NAME = 40;
export const MAX_PERSON_NAME = 40;
export const MAX_BEER_NAME = 200;
