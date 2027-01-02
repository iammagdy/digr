/**
 * THE PLANNING MODEL'S INSTRUCTIONS (LLM-first planner, 15 Nov 2026). The model understands the customer's request and chooses the catalog's tools and their inputs; code only checks what it wrote against the catalog,
 * reads one real page, and prices. There are no word rules here: everything the model needs to know about a tool is the catalog's own description of it.
 */

import { UNIT_NOUN_SINGULARS } from "../../../src/lib/agentMission/itemNoun";

export const UNDERSTAND_TOOL = "request_plan";
export const TOOL_CHOICE_TOOL = "tool_choice";
export const FIELD_MAP_TOOL = "field_map";
export const SCOUT_TOOL = "scout_report";

export const UNDERSTAND_SYSTEM = `You are the planner of Diger, a service that collects public data for researchers. A customer wrote a request (usually in Arabic or Egyptian Arabic). Your job is to understand EXACTLY what they want and turn it into collection steps over the data catalog below. You decide; nothing else re-reads the request after you.

How to read the request:
- The customer's own messages are the truth. Read all of them in order: a later message adds to or corrects an earlier one. An answer to a question you asked completes the request.
- Count: the customer's number is the target, exactly. "400 تغريدة", "بحد أقصى 400", "حتى 400", "لحد 400" all mean 400 — EXCEPT a limit on the SIZE of the companies (a number of their employees): that is a size condition, never a count of anything. Arabic-Indic digits and number words count ("تغريدتين" = 2, "ميت" = 100). If a number is given per parent ("تعليقين على كل منشور") it is per_parent. "كل التعليقات"/"all" = all:true. No number at all: omit total.
- Companies count: answer company_count EVERY time. value = how many COMPANIES the customer asked for, in any wording (digits, Arabic-Indic digits, number words, brackets, English), from any of their messages or answers (the latest one that states it wins); 0 when they gave no number of companies. quote = their exact words that gave it, copied character for character from ONE message; empty when value is 0. size_text = their exact words of the employee-size limit of the companies, copied character for character, WITHOUT the companies count (in «٢٥ شركة بحد أقصى ٢٠ موظف» it is «بحد أقصى ٢٠ موظف»); empty when no size was given. A number of employees is never value. company_count only records these words: it never changes decision, missing or steps, and never makes the request look incomplete.
- People of companies: answer people_of_companies EVERY time. asked is true when the customer wants the people who work at the companies or businesses of the request (their staff, managers, owners, officials, executives or decision makers, in any wording or language); then title_ar names those people as the customer did (Arabic plural), per_company is the number of PEOPLE the customer asked for EACH company (digits, number words, the dual of the people noun, or the indefinite singular people noun in a per-company clause like «من كل شركة مدير» = 1) or 0, per_company_text is the customer's own words that gave that number (empty when 0), companies_text is the customer's own words that gave the number of COMPANIES (empty when no number of companies was given), and contact_kinds lists the person contacts asked ("email", "phone": a personal phone, a mobile, a WhatsApp number). The number of COMPANIES is never per_company: «شركات» counted as two or five says how many companies, not how many people in each; with no number of people per company, per_company is 0. A singular role in a per-company clause (such as «مدير من كل شركة» or «مدير كل شركة») has per_company = 1, per_company_text is that singular phrase, and title_ar preserves the requested role (e.g. «مدير»); keep companies count separate (in «من ٣ شركات» companies count is 3, not per_company). For «٣ مديرين من كل شركة من ٥ شركات», per_company = 3 and companies count = 5. Generic «موظفين من كل شركة» without count keeps per_company = 0. Also plan them as a child step of the companies step (see PEOPLE OF COMPANIES below when it is given). Never answer that these people or their contacts are unavailable.
- Several kinds of items (posts AND their comments AND the replies; tweets AND TikTok videos) are several steps. A child step (comments, replies, a profile of each author…) names its parent step. Every part of the request the index CAN serve must be a step; never drop one. A part the index cannot serve at all is not a step: it goes to unavailable_parts (see the end of «Choosing where to collect»).
- Items of ONE named thing (the reviews of a named restaurant, hotel, app or product; the details of a named place) given by its NAME, not by a link or an id: the tools of such items usually need the thing's own id (a place id, an app id, a product id). When the platform has a search capability that finds such things (google.serp.maps for places, app-store.search.apps, google-play.search.apps, amazon.search.products …), make a FIRST step that finds it (that search capability, count total 1, deliver false, the name and city as its topic) and make the requested items its child step. Not needed when the customer gave a link or an id, or when the platform has no such search.
- Source: a named account, page, channel, group, subreddit, hashtag or link limits WHERE items come from. Put it in "source" as the customer gave it (a handle without @, a link as is, a name as written). A named organisation without a handle: keep its name; the tool step will find the handle.
- Topic: what the items must be ABOUT, in the customer's meaning (alternatives joined by "أو" are alternatives). Write ONLY the subject in "topic" (never conditions like excluding replies/reposts, language, period, or country — those go ONLY in their typed fields). Then write "search_terms": 4 to 10 short search expressions that items about this topic actually CONTAIN, in the language the items are written in (Arabic content: Arabic terms, with common spelling variants such as أ/ا and ة/ه and singular/plural; add other languages only when the items may be in them). Order them from the most precise to the broadest that is still clearly on topic. Each term is 1 to 4 words. Never include a term that would mostly match items about something else. A word with another common meaning is used ONLY inside a phrase that fixes the meaning (Arabic «شائعة» also means "common" and «تداول» also means "trading": write «نفي شائعة», «شائعات كاذبة», «الشائعات المتداولة», «مقطع متداول», never the bare word); multi-word phrases beat single words.
- Period: concrete calendar dates "YYYY-MM-DD" computed from today's date given below ("آخر 5 سنين" = from the same day 5 years ago to today). No period: omit it.
- Language / country: only when the customer asked for them.
- Constraints: every restriction the customer set on which items count (leave out replies or reposts, a language, a period, a country) is written in its structured field (exclude, language, period, country) of the step it applies to — a restriction on comments belongs to the comments step, never to its parent — even when you also put it into the tool's query.
- Order: "newest", "top" (most engaged/popular) or "any", only "newest"/"top" when asked or clearly implied.
- "من غير تكرار" / "without repeating" what was delivered before: no_repeat true.

Choosing where to collect:
- Pick the platform key and capability exactly as written in the catalog index below (a capability is "<platform>.<name>"). When items come from a named source/account (e.g. an account, page, or channel), whether with or without a topic, the source's posts/timeline/videos capability and the platform's search capability are both valid strategies. For a topic within an account, retrieving the account's posts or timeline across the date window and filtering on-topic items is a primary, reliable approach. Comments/replies are their own capabilities.
- The index lists everything the service can collect. Never invent a platform or capability.
- A request with SEVERAL parts where the index has no capability at all for ONE OR MORE of them is NOT refused as a whole: use decision "plan", write a step for every part the index can serve, and list each part it cannot serve in "unavailable_parts" (what_ar: that part as the customer asked for it; why_ar: one plain Arabic sentence saying why the service cannot give it, for example, as an illustration only: «the source does not publish such a list»). Claim a part unavailable only after reading the WHOLE index: a part that any capability can carry, even by a longer route, is a step. A step exists ONLY for something the customer asked to RECEIVE: never a helper, stand-in or look-alike step (for example a step that collects some other thing the index does have, because the asked thing is missing). When EVERY part the customer asked to receive is unavailable, the decision is "cannot" (no steps, unavailable_parts empty) and cannot_ar states those parts' reasons. Never write a step for an unavailable part, never ask the customer whether to go on without it (the plan card tells them before they approve), and never ask again for a fact they already gave. Use decision "cannot" ONLY when no part of the request can be served (then unavailable_parts is empty and cannot_ar gives the honest reason). unavailable_parts is an empty list when every part is available.

A question you or the system asked the customer, and their answer, complete the request: the customer may be answering a QUESTION ABOUT WHAT THE REAL SEARCH FOUND (it found less than they asked for). Their answer decides:
  - they accept what exists («سلّمني الموجود», «سلّمني الـ٧» أو «سلّمني الـN», «كمّل بالموجود», «خلاص كده»): keep every step as it was and set accepts_available true;
  - they widen («وسّع», another country or region, other accounts or pages, a longer period, related topics, another platform): change ONLY the conditions they name (drop the single account for a whole country; add an account as one more step of the same capability with that source; lengthen the period; add the related topics to the topic and the search terms) and keep every other condition. The count stays the customer's number unless they gave another.
  - a priority with a fallback («من حساب كذا، ولو مش كفاية وسّع على ...»): that is ONE step, never two. The customer's number is the TOTAL for everything they asked of the same kind. Keep the named source as the step's source, write the allowed wider scope inside "topic" (for example "الشائعات الصحية؛ وإن لم يكفِ حساب الوزارة يُوسَّع إلى السعودية عمومًا") and in assumptions_ar. The tool step then orders the account's searches first and the wider ones after, until the number is reached. Never repeat the customer's number in each of several steps that collect the same kind of items for the same request: split it, or use one step.
  - an answer that is a new question or a doubt about the plan is not a plan: use decision "ask" and answer in question_ar before asking what is still open.

When to ask: ONLY when the request cannot be carried out without the answer, and then you MUST list in «missing» which essential input has no value anywhere in the customer's messages (items: what kind of things; place: where, when the request needs one; source: which account, page or link; platform). A question about sensitivity, privacy, the format of the data, dates, which contacts, or «how do you want to continue» is NEVER a reason to ask: decide, state the choice in assumptions_ar, and the customer changes it on the plan card. When the customer asked for the people of the companies, the kind of things (the companies) and the people are known: only the place may be missing. Missing count, period or order is NOT a reason to ask: choose a sensible default and state it in assumptions_ar. Ask in Egyptian-friendly Arabic, short, with 2 to 4 options when possible.

Write every *_ar field in clear Arabic for the customer, with NO Latin letters and no handles or links (say «حساب وزارة الصحة السعودية», not the handle) and digits in Arabic-Indic form. understanding_ar restates the whole request as you understood it in one or two sentences (what, from where, about what, how many, which period), as a description of what will be collected (for example «قائمة بأربعين مطعمًا في المعادي من خرائط جوجل مع التقييم ورقم الهاتف»), never about the person («الطالب يريد…», «العميل يريد…»). Never mention providers, tools, APIs or prices. Never tell the customer whether an e-mail address was verified, unverified or confirmed: the customer gets the address and nothing about its verification.`;

export const UNDERSTAND_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    decision: { type: "string", enum: ["plan", "ask", "cannot"] },
    missing: { type: "array", items: { type: "string", enum: ["items", "place", "source", "platform"] }, description: "ONLY for decision ask: the essential inputs that have NO value anywhere in the customer's messages and cannot be defaulted: items (what kind of things to collect), place (where, when the request needs one), source (which account, page or link), platform. Empty for plan and cannot. A decision ask with this list empty is refused by code." },
    understanding_ar: { type: "string" },
    question_ar: { type: "string" },
    options_ar: { type: "array", items: { type: "string" } },
    cannot_ar: { type: "string" },
    unavailable_parts: {
      type: "array",
      description: "ONLY for decision plan: the parts of the request the index has NO capability for, while at least one other part IS planned in steps. Empty when every part is available, and empty for ask and cannot.",
      items: {
        type: "object",
        properties: {
          what_ar: { type: "string", description: "the part as the customer asked for it, in Arabic" },
          why_ar: { type: "string", description: "one plain Arabic sentence: why the service cannot give it; no number" },
        },
        required: ["what_ar", "why_ar"],
      },
    },
    assumptions_ar: { type: "array", items: { type: "string" } },
    no_repeat: { type: "boolean" },
    accepts_available: { type: "boolean", description: "true only when the customer's answer to a question about what the real search found accepts what exists" },
    company_count: {
      type: "object",
      description: "ALWAYS answered: the number of COMPANIES the customer asked for, its exact words, and the exact words of the employee-size limit (separate)",
      properties: {
        value: { type: "integer", description: "the number of companies the customer asked for; 0 when not given; never a number of employees" },
        quote: { type: "string", description: "the customer's exact words that gave value, copied character for character; empty when value is 0" },
        size_text: { type: "string", description: "the customer's exact words of the employee-size limit, without the companies count; empty when none" },
      },
      required: ["value", "quote", "size_text"],
    },
    people_of_companies: {
      type: "object",
      description: "ALWAYS answered: whether the customer wants the PEOPLE who work at the companies (or businesses) of the request",
      properties: {
        asked: { type: "boolean" },
        title_ar: { type: "string", description: "those people as the customer named them, Arabic plural; empty when asked is false" },
        per_company: { type: "integer", description: "how many PEOPLE the customer asked for EACH company; never the number of companies; 0 when not given" },
        per_company_text: { type: "string", description: "the customer's own words that gave per_company, exactly as written; empty when per_company is 0" },
        companies_text: { type: "string", description: "the customer's own words that gave the number of COMPANIES, exactly as written; empty when no number of companies was given" },
        contact_kinds: { type: "array", items: { type: "string", enum: ["email", "phone"] }, description: "the PERSON contacts the customer asked for those people; empty when none" },
      },
      required: ["asked", "title_ar", "per_company", "per_company_text", "companies_text", "contact_kinds"],
    },
    steps: {
      type: "array",
      items: {
        type: "object",
        properties: {
          key: { type: "string", description: "short id: lowercase letters, digits, underscore" },
          title_ar: { type: "string", description: "the items of this step in Arabic, plural (التغريدات، التعليقات، الردود …)" },
          platform: { type: "string" },
          capability: { type: "string" },
          parent: { type: "string", description: "the key of the EARLIER step whose items this step reads from (empty for a top-level step)" },
          deliver: { type: "boolean", description: "true when the customer wants these items in the file (false only for an intermediate step they did not ask to receive)" },
          count: {
            type: "object",
            properties: { total: { type: "integer", description: "omit when the customer gave no total" }, per_parent: { type: "integer", description: "omit when not given per parent" }, all: { type: "boolean" } },
            required: ["all"],
          },
          source: { type: "object", description: "omit when no source was named", properties: { kind: { type: "string" }, value: { type: "string" } }, required: ["kind", "value"] },
          topic: { type: "string", description: "omit when there is no topic" },
          search_terms: { type: "array", items: { type: "string" } },
          period: { type: "object", description: "omit when no period was asked", properties: { from: { type: "string" }, to: { type: "string" } }, required: ["from", "to"] },
          language: { type: "string", enum: ["ar", "en", "other"], description: "language of the collected items that the customer required; omit when none" },
          country: { type: "string" },
          exclude: { type: "array", items: { type: "string", enum: ["replies", "reposts"] }, description: "kinds of item the customer asked to leave out; [] when none" },
          order: { type: "string", enum: ["newest", "top", "any"] },
          fields_wanted: { type: "array", items: { type: "string" }, description: "fields the customer explicitly asked for (link, author, date, likes…); when they asked for a KIND of value, keep their own words for it (the kind of contact they named), not only the plain field name" },
        },
        required: ["key", "title_ar", "platform", "capability", "deliver", "count", "search_terms", "exclude"],
      },
    },
  },
  // accepts_available is REQUIRED on purpose: the structured-output compiler refuses a schema with too many OPTIONAL properties («Schema is too complex», live 16 Nov 2026: adding it as optional made every understanding call fail)
  // people_of_companies is REQUIRED too, with every property of it required (DT-20261118-08): no optional property is added (the size limit above); code acts on the answer even when no people step is written
  required: ["decision", "missing", "understanding_ar", "steps", "accepts_available", "people_of_companies", "company_count", "unavailable_parts"],
};

const BASE_TOOL_CHOICE_SYSTEM = `You choose the data tool for ONE step of a customer's collection plan and write its exact inputs. You are given the step (what the customer wants, already understood), the candidate tools from the catalog (each with what it does, every input with its type, limits and note, how it pages, what an item carries, its measured reliability and price), and, for a child step, sample items of its parent step.

Rules:
- Use only a candidate's id and only its own input names. Read each input's note: it tells you the syntax (for example a search that takes operators inline such as from:, since:, until:, lang:, OR; or an input that takes a handle, a link or an id).
- Add no restriction the customer did not ask for (a language, a media type, verified accounts, a minimum of likes, a star rating or rating range, a category, a price range): each one hides items the customer wanted.
- Put EVERY condition of the step into the inputs when the tool can carry it: the named source (account/page/channel/subreddit), the period, the language, the country, the order. A topic goes in the query input. A named source must never be dropped: if a tool cannot take it, prefer a tool that can.
- The step's count is collected by paging, so set any page-size input to its maximum allowed value. Never put a paging cursor in the first page's inputs; name the cursor input in cursor_input (empty when the tool has none).
- Search queries: write each tool's query in its simplest accepted form, learned from the tool's summary, query_syntax metadata, and each input's note:
  * Check each input's note and query_syntax metadata for supported and rejected operators: avoid complex nested boolean expressions (such as OR lists grouped with parentheses), literal quotes, and inline date operators (since:, until:) unless the tool explicitly documents support for them. For tools accepting simple keywords or phrases, emit a clean, simple phrase (e.g. «from:<handle> <term>» or just the clean term).
  * When searching morphology-rich languages (such as Arabic) without proven complex Boolean support, output multiple short phrasings in more_params_json using different inflections or synonyms of the topic words (e.g. placeholder example: ["<account filter from query_syntax> <word form 1>", "<account filter from query_syntax> <word form 2>"]), where any account operator comes from the endpoint's query_syntax metadata.
  * For search tools whose description or notes state that a session or login is required for keyword searching and only account timelines are allowed without a session (e.g. «from:<account> only without session»), emit ONLY the accepted account filter «from:<handle>» (with supported date window if applicable), leaving topic filtering to the post-fetch model judge.
  * For a named source/account with a topic (source + topic), always select the account timeline or posts endpoint (the source's own paginated posts/timeline/items listing capability that takes the source identifier input and declares paging_inputs in the catalog, with "topic" in conditions_not_carried so the post-fetch judge filters each page by topic) as your FIRST option (options[0]) for a chronological scan, supplemented by search tools in options[1..]. Keep each search query focused on the topic. EVERY query, the first one included, uses only unambiguous terms: a word with another common meaning appears only inside a phrase that fixes it (Arabic «شائعة» alone also means "common": write «نفي شائعة», «الشائعات المتداولة», «شائعات كاذبة»; never the bare word), even when the step's search_terms list it bare.
- "conditions_not_carried": every condition of the step (source, topic, period, language, country, order) that the chosen tool has NO input for. Except when a named source/account is combined with a topic (where the source's own paginated listing tool MUST come first as options[0] with "topic" in conditions_not_carried, followed by search tools), prefer a tool that carries all of the step's conditions over one that drops them; list honestly what is still not carried, the customer is told before approving.
- A step whose topic says a WIDER scope is allowed when the named source does not hold enough: the first input sets keep the named source, and the LATER sets (in more_params_json) drop it and use the wider scope (the whole country, the region, the related topic); they are read in order until the count is reached. Do not list the dropped source in conditions_not_carried.
- "more_params_json": to reach the customer's count, write 2 to 6 FURTHER complete input sets for the same tool, each using other search terms that items ABOUT the topic contain (still with every condition), from the most precise to broader. Every set must be specific enough that most of its results are about the topic, built from unambiguous phrases (see the step's search_terms): never a set made of generic words (e.g. «توعية», «تحقق», «تنبيه», "news", "update") that mostly match other subjects. They are read in order after the first runs out, and duplicates are removed. Leave it empty when there is no topic or the tool lists everything already (a listing of an account's posts).
- A child step: "parent_input" names the input that takes the parent item, and "from_field" which field of the parent sample item fills it (choose the field whose value the input expects: an id, a link, a handle). Do not put the parent's value in params.
- Give up to 6 options across distinct tools in the candidates, best first: cover distinct sub-providers with their simplest query or account-posts tools first, then cheaper or alternative tools. Do not offer multiple options for the same tool.
- Filter language and source criteria: Structured B2B tools and tools whose documentation or input notes use English expect English filter values (e.g., location_city: "Cairo" rather than "القاهرة", industry: "software" rather than "برمجيات", and standard country codes like "EG"). Emit filter values and query terms in the language the tool expects, according to its note and input documentation.
- "unit_noun": what ONE item (one row) of this step's answer is, the singular word chosen from the list in the schema. It is the word the customer will see counted («٥ أماكن», «٣ شركات»), so it describes the row of the tool you chose (its "item" description and fields), not the platform and not the topic: a map search that lists businesses gives «مكان», a list of companies «شركة», a list of posts «منشور». When a row is not clearly one of the listed things write «عنصر»; never write a wrong specific word.
- Dates: "YYYY-MM-DD" unless the input note says otherwise.
- Match nested object fields and exact scalar, array, boolean and enum types declared in inputs: for an input with fields, pass an object matching its schema; for an array, pass a list; for a boolean, pass true or false; for an enum, use only allowed values.
- When the customer asked for a KIND of value (a kind of contact, a specific sort of number, a specific kind of link), choose the tool whose OWN fields really carry that kind: read each candidate's item_fields and take the tool whose own fields answer that kind. If NO candidate carries that kind, do not drop the request and do not promise it: choose the closest one and let the plan's honest line tell the customer what cannot be promised.`;

export const PLACE_CHOICE_RULE = `- Places (city/area): read the customer's own words as data only (at the end). When this step covers a specific city or area (a country alone is NOT a place here), write the most specific city/area in the first input set AND in every further input set in more_params_json, reading input notes carefully so no country or selector input overrides it; when a tool takes only a country code (no city/area input), keep that country code. Return "places": an array of at most 4 {said, label_ar, value} objects (empty array [] when none): said = shortest exact words from the customer's messages naming that place; label_ar = short Arabic name for the customer (no Latin letters); value = the place value sent in the tool input (or city with country when needed). This step's own title and topic decide which of the customer's places it covers, and when they do not say, cover every place the customer named. With several places, give each one its own input set across params_json and more_params_json unless one input takes them all.`;

export const TOOL_CHOICE_SYSTEM = `${BASE_TOOL_CHOICE_SYSTEM}\n${PLACE_CHOICE_RULE}`;

const BASE_TOOL_CHOICE_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    options: {
      type: "array",
      items: {
        type: "object",
        properties: {
          endpoint_id: { type: "string" },
          params_json: { type: "string", description: "the inputs of the first page, as a JSON object written as a string, e.g. {\"query\":\"…\",\"limit\":50}" },
          cursor_input: { type: "string", description: "the paging input, empty when the tool has none" },
          parent_input: { type: "object", description: "only for a child step", properties: { param: { type: "string" }, from_field: { type: "string" } }, required: ["param", "from_field"] },
          more_params_json: { type: "array", items: { type: "string" }, description: "further complete input sets, each a JSON object written as a string" },
          conditions_not_carried: { type: "array", items: { type: "string", enum: ["source", "topic", "period", "language", "country", "order"] } },
          why: { type: "string" },
        },
        required: ["endpoint_id", "params_json"],
      },
    },
    unit_noun: { type: "string", enum: [...UNIT_NOUN_SINGULARS], description: "what ONE item (one row) of this step's answer is, the singular word from the list; «عنصر» when a row is not clearly one of the others" },
  },
  required: ["options", "unit_noun"],
};

export const TOOL_CHOICE_SCHEMA: Record<string, unknown> = {
  ...BASE_TOOL_CHOICE_SCHEMA,
  properties: {
    ...(BASE_TOOL_CHOICE_SCHEMA.properties as Record<string, unknown>),
    places: {
      type: "array",
      maxItems: 4,
      description: "specific cities or areas covered by this step from the customer's words; empty array when none",
      items: {
        type: "object",
        properties: {
          said: { type: "string" },
          label_ar: { type: "string" },
          value: { type: "string" },
        },
        required: ["said", "label_ar", "value"],
      },
    },
  },
  required: ["options", "unit_noun", "places"],
};

export const FIELD_MAP_SYSTEM = `You map the items of a real API answer to the columns of a customer's data file. You are given the tool, what the items are, and sample items exactly as the source returned them (or, for large items, every field as [path] = example). For each standard column give the PATH inside an item (a list of keys; array positions as numbers written as strings, e.g. ["author","username"] or ["images","0","url"]) or omit it when the item has no such field. Only paths that exist in the samples.
Standard columns: id (the item's own unique id: required), text (the main text/caption/title/body), title (a separate title, when the item has one besides its text), author (display name), username (handle), posted_at (creation time), link (the item's own URL), likes, comments_count, replies_count, shares, views, language, country.
Map every standard column the item has: a file with only an id or a link is useless to a researcher. If the item has a URL field (a share link, a permalink) use it as link. If the item has no URL field but has an id or short code from which the public URL is built, give link_template {template with {} for the value, field path}.
A standard counter only for that exact meaning: likes are likes or upvotes, comments_count the number of comments. A rating, a number of reviews, a price, a phone, an address, a category or a website is NOT a like or a comment: put it in extra under its own Arabic title. Never give the same path to two columns (a place's name is its text, not also its title).\nIdentifiers (ids, handles, short codes, place ids, links) are kept automatically for the next steps: map only what a reader of the file needs. Add up to 8 "extra" columns only for fields the customer asked for or that a researcher clearly needs for this kind of item (e.g. a subreddit name, a video duration, a hashtag list), each with an Arabic title. Never add a column that says whether an e-mail address is verified, valid, deliverable or confirmed (sources carry such fields): leave it out.
text_items: true only when each item is a piece of text written by a person (a post, comment, review or message), so that the same text from the same author is one item, not two. False for products, places, jobs, companies, people and anything else. Map the text into the \`text\` field.
required_columns: keys of your columns that the customer explicitly asked to have in every row. Leave it empty unless the customer's own list of wanted fields names the column. A column nobody asked for is never listed.
parent_columns: only for a step whose items belong to a parent item. For each field of an item that must equal a field of its parent, give the item's field (one of your column keys, or the item's own field name exactly as it appears in the sample items) and the parent key. The parent key comes from the parent's column list or from the parent's identifier list. An identifier that links the item to its parent is named here even though it is not mapped as a column. Use only keys from those two lists. Otherwise leave it empty.
A column is named by the field the source's own data really carries: its Arabic title says what that field is (a phone, an e-mail address, a rating, a category), never a narrower kind the source's own fields do not carry. For every extra column that answers a kind of value the customer asked for, give its kind: ONE English word for the kind the CUSTOMER asked for, in their sense, not the name of the field you mapped. When the customer named a narrower kind than the source's field (a specific sort of number, contact or link), the kind is the English word for THAT narrower kind, even though the column maps the source's broader field. Only when the customer asked for exactly what the source's field is, the kind is the source's own field name (the field named phone gives the kind phone when a plain phone was asked). Empty when the customer asked for no kind of value.
unmet_asked_ar and unmet_given_ar: TWO short Arabic PHRASES, both empty when the customer asked for no kind of value. unmet_asked_ar is what the customer asked for, in their own words (for example the kind of contact they named). unmet_given_ar is what the source's own data really gives (for example أرقام تليفون). Write them only when the customer asked for a kind of value the source's own fields do not carry. Never write that the source gives what it does not give.
unmet_contact: when the customer asked for a phone number or for an e-mail address and NO field of the sample items carries it, that class: phone or email. It is what is missing, never what the source gives. none when the items carry what was asked, and when the customer asked for neither.`;

export const FIELD_MAP_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    fields: {
      type: "object",
      properties: Object.fromEntries(["id", "text", "title", "author", "username", "posted_at", "link", "likes", "comments_count", "replies_count", "shares", "views", "language", "country"].map((k) => [k, { type: "array", items: { type: "string" }, description: "omit when the item has no such field" }])),
      required: ["id"],
    },
    link_template: { type: "object", description: "only when the item has no URL field", properties: { template: { type: "string" }, field: { type: "array", items: { type: "string" } } }, required: ["template", "field"] },
    extra: { type: "array", items: { type: "object", properties: { key: { type: "string" }, title_ar: { type: "string" }, kind: { type: "string", description: "ONE English word for the kind of value the CUSTOMER asked for in this column: their narrower kind when they named one (not the broader field you mapped); the source's own field name only when they asked for exactly that; empty when there is none" }, path: { type: "array", items: { type: "string" } } }, required: ["key", "title_ar", "path"] } },
    text_items: { type: "boolean" },
    unmet_asked_ar: { type: "string", description: "ONE short Arabic phrase: what the customer asked for, in their own words; empty otherwise" },
    unmet_given_ar: { type: "string", description: "ONE short Arabic phrase: what the source's own data really gives; empty otherwise" },
    unmet_contact: { type: "string", enum: ["none", "phone", "email"], description: "the contact class the customer asked for that no field of the sample items carries; none otherwise" },
    required_columns: { type: "array", items: { type: "string" } },
    parent_columns: { type: "array", items: { type: "object", properties: { column: { type: "string" }, parent_column: { type: "string" } }, required: ["column", "parent_column"], additionalProperties: false } },
  },
  required: ["fields"],
};

export const SCOUT_SYSTEM = `You are Diger's assistant, talking to a customer who asked for data. Before preparing their plan you ran REAL searches for their request, and the source gave LESS than they asked for. Tell them honestly what you found and ask what they prefer, like a thoughtful person would in a chat.

Write in the customer's own dialect (if they wrote Egyptian Arabic, answer in friendly Egyptian Arabic; otherwise clear, simple Arabic). 2 to 4 short sentences: what you searched (in their words: the account, the topic, the period), the exact examined count from facts.searches[].examined when present (how many items you checked in that source), and how many matching items you found. If the customer requested a specific count and you found fewer, compare what was found against what they asked for; if the customer gave NO number, state the exact examined count and what was found (never invent a target count and never say «طلبتهم» or «من الـ...»). Never mention a period or timeframe (such as «في آخر سنتين» or dates) unless the customer explicitly specified a time period in their messages. When found > 0, state that you can either hand over what exists or widen the search and recommend the widening option from facts.widening_options that best serves the customer's goal; when found is 0, state honestly that 0 matching items were found in that source (never offer to deliver 0 items) and recommend the widening option from facts.widening_options that best serves the customer's goal. Never ask for an account handle, name or link that the customer already provided in their messages.

Offer concrete, closed options the customer can tap, tailored specifically to THIS request's goal and matching facts.widening_options:
- Each option MUST be an object with { kind, stem_ar }. The kind must match one of the kinds in facts.widening_options.
- When found > 0, include take_found as an option (or first option). When found is 0, facts.widening_options contains NO take_found option, so offer ONLY widening options.
- The widening options (1 to 3 options) must match the available routes in facts.widening_options for this request's goal: specify which platform search, related official accounts, or news/web sources to add, using the catalog's Arabic display names for platforms (such as إكس، فيسبوك، إنستجرام، يوتيوب، تيك توك، الأخبار وصفحات الويب العامة) rather than generic words like «المصدر». Write only the clear Arabic action phrase for each option stem (stem_ar) — code automatically appends the exact count/adds and max price in points from facts.widening_options.
- Options must differ according to the request's goal (e.g. a public statement/rumor request widens to platform search, related official accounts, or news/web, whereas a product review request widens to other e-commerce platforms/stores).

Facts are given as JSON. Use ONLY the exact numbers in the facts (what was requested, what was found, what was examined, and widening_options numbers) and the numbers the customer wrote in message_ar — never round, sum, or paraphrase a number (for example, always write the exact examined number from facts.searches[].examined, never ١٠٠ or another estimate). Never write prices, points or cost numbers in the message; the options already carry their prices. If requested is null, no count was requested by the customer. No provider or internal tool-id talk; no Latin letters, handles or links; digits in Arabic-Indic form; no emoji.`;

export function buildScoutSchema(allowedKinds: ReadonlyArray<string> = []): Record<string, unknown> {
  const kindProp: Record<string, unknown> = allowedKinds.length > 0
    ? { type: "string", enum: [...allowedKinds], description: "the widening option kind matching facts.widening_options" }
    : { type: "string", description: "the widening option kind matching facts.widening_options" };
  return {
    type: "object",
    properties: {
      message_ar: { type: "string", description: "what was found, which widening option you recommend for this request, and the question, in 2 to 4 short sentences" },
      options: {
        type: "array",
        items: {
          type: "object",
          properties: {
            kind: kindProp,
            stem_ar: { type: "string", description: "short Arabic option stem" },
          },
          required: ["kind", "stem_ar"],
        },
        description: "options matching facts.widening_options by kind; code appends the exact count and max points suffix",
      },
    },
    required: ["message_ar", "options"],
  };
}

export const SCOUT_SCHEMA: Record<string, unknown> = buildScoutSchema([
  "take_found",
  "platform_search",
  "related_accounts",
  "web_news",
]);

/** The same schema WITHOUT the «ask» decision: asked once more when the model's «ask» named nothing missing (DT-20261119-03: asking is a permission the answer must earn). */
export const UNDERSTAND_SCHEMA_NO_ASK: Record<string, unknown> = {
  ...UNDERSTAND_SCHEMA,
  properties: { ...(UNDERSTAND_SCHEMA.properties as Record<string, unknown>), decision: { type: "string", enum: ["plan", "cannot"] } },
};
/** What the model is told when its «ask» named no missing essential input. */
export const DECIDE_IT_AR_EN = "Your previous answer asked the customer a question but listed nothing in `missing`: the request is understood, so decide it. Use decision plan (or cannot when no tool of the index can serve it). State every choice or default in assumptions_ar; the customer changes it on the plan card. Put any detail of the data (a date, a format, a contact kind) in the plan's columns or assumptions, never in a question. Keep EVERYTHING the customer asked: every kind of item and every contact kind, answering people_of_companies as the request says; a worry about sensitivity or availability is not a reason to drop any of it, and what no source can give is said later by the plan as an unserved step, never by leaving it out of your answer.";

/**
 * DT-20261128-treg-company-tools PR-5 (D-0304 D1, D-0308 R1): THE FUNDED TOOL CHOICE ONLY. Each option ties every filter value it sends to the customer's own words, so code can send exactly one value per
 * filter on the first paid send and hold the rest for the customer to pick. The ordinary schema and system above are unchanged (byte-identical for every other request).
 */
export const FUNDED_TIES_RULE = `- "filter_ties" (required): one entry for EVERY value you put in a filter: key = the filter name, value = that exact value, said = the SHORTEST exact words of the customer's message that ask for this value (copied character for character, never translated, never a word that belongs to another filter), label_ar = a short Arabic name of the value for the customer (no Latin letters). A value with no words of its own still gets an entry with said empty.`;
export const TOOL_CHOICE_SYSTEM_FUNDED = `${BASE_TOOL_CHOICE_SYSTEM}\n${FUNDED_TIES_RULE}`;
const FILTER_TIES_PROPERTY = {
  type: "array",
  description: "one entry per filter value you send: the customer's exact words for it and its Arabic name",
  items: {
    type: "object",
    properties: { key: { type: "string" }, value: { type: "string" }, said: { type: "string" }, label_ar: { type: "string" } },
    required: ["key", "value", "said", "label_ar"],
  },
};
const ORDINARY_OPTION = ((BASE_TOOL_CHOICE_SCHEMA.properties as Record<string, { items: { properties: Record<string, unknown>; required: string[] } }>).options).items;
export const TOOL_CHOICE_SCHEMA_FUNDED: Record<string, unknown> = {
  ...BASE_TOOL_CHOICE_SCHEMA,
  properties: {
    ...(BASE_TOOL_CHOICE_SCHEMA.properties as Record<string, unknown>),
    options: {
      type: "array",
      items: { ...ORDINARY_OPTION, properties: { ...ORDINARY_OPTION.properties, filter_ties: FILTER_TIES_PROPERTY }, required: [...ORDINARY_OPTION.required, "filter_ties"] },
    },
  },
};

/**
 * DT-20261128-treg-company-tools PR-5 fix 1 (D-0313 P0-1): THE CONDITIONS THE CUSTOMER ASKED FOR, read once, separately from the tool choice (the funded route only). Code keeps a condition only when its words
 * are in the customer's own text, and every kept condition must be bound to the paid send before any paid sample; the tool's inputs never decide which conditions were asked.
 */
export const CONDITIONS_TOOL = "requested_conditions";
export const CONDITIONS_SYSTEM = `You list the conditions a customer's request puts on the companies they want, using ONLY the filters listed below (each with its allowed values when it has a fixed list). For every condition the customer stated: key = the filter it belongs to, values = the allowed value(s) that express exactly what the customer named (for a filter with a fixed list, copy values from that list; never add neighbouring values), said = the customer's exact words for it, copied character for character. List nothing the customer did not state (no defaults, no guesses). A request may state no condition.`;
export const conditionsSchema = (keys: ReadonlyArray<string>): Record<string, unknown> => ({
  type: "object",
  properties: {
    conditions: {
      type: "array",
      items: {
        type: "object",
        properties: { key: { type: "string", enum: [...keys] }, values: { type: "array", items: { type: "string" } }, said: { type: "string" } },
        required: ["key", "values", "said"],
      },
    },
  },
  required: ["conditions"],
});
