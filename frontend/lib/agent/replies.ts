import type { ShippingSlot, SupportedLanguage } from "./policy";

type ByLanguage = Record<SupportedLanguage, string>;

const templates: Record<string, ByLanguage> = {
  notReachableGreeting: {
    en: "Hi, this is Dellivery about your {brand} COD parcel. Today's delivery attempt didn't go through. Can we schedule another delivery? Please tell us a day (today, tomorrow or day after) and a time: morning, afternoon or evening.",
    hi: "नमस्ते, मैं Dellivery से बात कर रहा हूँ। आपका {brand} का COD पार्सल आज डिलीवर नहीं हो पाया। क्या हम दोबारा डिलीवरी तय कर सकते हैं? कृपया दिन बताइए (आज, कल या परसों) और समय: सुबह, दोपहर या शाम।",
    hinglish:
      "Hi, main Dellivery se baat kar raha hoon. Aapka {brand} ka COD parcel aaj deliver nahi ho paya. Kya hum dobara delivery schedule kar sakte hain? Please batayein — aaj, kal ya parso, aur time: morning, afternoon ya evening.",
    ta: "வணக்கம், நான் Dellivery-லிருந்து பேசுகிறேன். உங்கள் {brand} COD பார்சல் இன்று டெலிவரி ஆகவில்லை. மீண்டும் டெலிவரி ஏற்பாடு செய்யலாமா? இன்று, நாளை அல்லது நாளை மறுநாள் — காலை, மதியம் அல்லது மாலை என்று சொல்லுங்கள்.",
  },
  addressGreeting: {
    en: "Hi, this is Dellivery about your {brand} parcel. The address on file looks incomplete. Please share your house/flat number, a nearby landmark, and the 6-digit pincode.",
    hi: "नमस्ते, मैं Dellivery से बात कर रहा हूँ। आपके {brand} पार्सल का पता अधूरा लग रहा है। कृपया मकान/फ्लैट नंबर, पास का लैंडमार्क और 6 अंकों का पिनकोड भेजिए।",
    hinglish:
      "Hi, main Dellivery se baat kar raha hoon. Aapke {brand} parcel ka address adhura lag raha hai. Please apna house/flat number, paas ka landmark aur 6-digit pincode bhejiye.",
    ta: "வணக்கம், நான் Dellivery-லிருந்து பேசுகிறேன். உங்கள் {brand} பார்சலின் முகவரி முழுமையாக இல்லை. தயவடையுங்கள், வீட்டு/ஃபிளாட் எண், அருகிலுள்ள லேண்ட்மார்க் மற்றும் 6 இலக்க பின்கோடை அனுப்புங்கள்.",
  },
  refusedGreeting: {
    en: "Hi, this is Dellivery about your {brand} parcel. We couldn't complete the delivery. If you didn't order it or don't want it, reply CANCEL. If you still want it, tell us a day and time.",
    hi: "नमस्ते, मैं Dellivery से बात कर रहा हूँ। आपका {brand} पार्सल डिलीवर नहीं हो सका। अगर आपने यह ऑर्डर नहीं किया या नहीं चाहते, तो CANCEL लिखिए। अगर चाहते हैं, तो दिन और समय बताइए।",
    hinglish:
      "Hi, main Dellivery se baat kar raha hoon. Aapka {brand} parcel deliver nahi ho saka. Agar aapne yeh order nahi kiya ya nahi chahiye, toh CANCEL likhiye. Agar chahiye, toh din aur time batayein.",
    ta: "வணக்கம், நான் Dellivery-லிருந்து பேசுகிறேன். உங்கள் {brand} பார்சல் டெலிவரி ஆகவில்லை. நீங்கள் ஆர்டர் செய்யவில்லை அல்லது வேண்டாம் என்றால் CANCEL என்று அனுப்புங்கள். வேண்டும் என்றால் நாள் மற்றும் நேரம் சொல்லுங்கள்.",
  },
  codGreeting: {
    en: "Hi, this is Dellivery about your {brand} COD parcel. If cash on delivery isn't convenient, you can pay online instead and we'll reschedule. Would you like a payment link?",
    hi: "नमस्ते, मैं Dellivery से बात कर रहा हूँ। आपका {brand} का COD पार्सल तैयार है। अगर कैश ऑन डिलीवरी ठीक नहीं है, तो आप ऑनलाइन भुगतान कर सकते हैं। क्या आपको पेमेंट लिंक चाहिए?",
    hinglish:
      "Hi, main Dellivery se baat kar raha hoon. Aapka {brand} COD parcel ready hai. Agar cash on delivery theek nahi hai, toh aap online pay kar sakte hain. Kya aapko payment link chahiye?",
    ta: "வணக்கம், நான் Dellivery-லிருந்து பேசுகிறேன். உங்கள் {brand} COD பார்சல் தயாராக உள்ளது. கேஷ் ஆன் டெலிவரி வசதியாக இல்லையெனில் ஆன்லைனில் பணம் செலுத்தலாம். பேமெண்ட் லிங்க் வேண்டுமா?",
  },
  reminder: {
    en: "Quick reminder about your {brand} parcel. Reply with a day and time (morning, afternoon or evening) to reschedule, or tell us if you no longer want it.",
    hi: "आपके {brand} पार्सल की याद दिलाने के लिए — दोबारा डिलीवरी के लिए दिन और समय (सुबह, दोपहर या शाम) बताइए, या बताइए अगर अब नहीं चाहिए।",
    hinglish:
      "Quick reminder — aapka {brand} parcel abhi bhi rakha hai. Reschedule ke liye din aur time (morning, afternoon ya evening) batayein, ya agar ab nahi chahiye toh bata dein.",
    ta: "விரைவு நினைவூட்டல் — உங்கள் {brand} பார்சல் இன்னும் எங்களிடம் உள்ளது. மீண்டும் டெலிவரிக்கு நாள் மற்றும் நேரம் (காலை, மதியம் அல்லது மாலை) சொல்லுங்கள், அல்லது வேண்டாம் என்றால் தெரிவியுங்கள்.",
  },
  stopConfirm: {
    en: "You've been opted out. We won't message you about this delivery again.",
    hi: "आपने ऑप्ट-आउट कर दिया है। हम इस डिलीवरी के बारे में फिर संदेश नहीं भेजेंगे।",
    hinglish:
      "Aapne opt-out kar diya hai. Hum is delivery ke baare mein dobara message nahi karenge.",
    ta: "நீங்கள் விலகிவிட்டீர்கள். இந்த டெலிவரி பற்றி மீண்டும் செய்தி அனுப்ப மாட்டோம்.",
  },
  noPromise: {
    en: "Sorry, we can't offer refunds, discounts or free delivery. We can reschedule the delivery (today, tomorrow or day after) or arrange a return.",
    hi: "क्षमा करें, हम रिफंड, छूट या मुफ्त डिलीवरी नहीं दे सकते। हम डिलीवरी दोबारा तय कर सकते हैं (आज, कल या परसों) या वापसी की व्यवस्था कर सकते हैं।",
    hinglish:
      "Sorry, hum refund, discount ya free delivery nahi de sakte. Hum delivery reschedule kar sakte hain (aaj, kal ya parso) ya return arrange kar sakte hain.",
    ta: "மன்னிக்கவும், நாங்கள் ரீஃபண்ட், தள்ளுபடி அல்லது இலவச டெலிவரி வழங்க முடியாது. டெலிவரியை மீண்டும் திட்டமிடலாம் (இன்று, நாளை அல்லது நாளை மறுநாள்) அல்லது திருப்பி அனுப்பலாம்.",
  },
  abuseClose: {
    en: "Understood. I won't continue this chat. If you need help, please contact Dellivery support. Thank you.",
    hi: "ठीक है, मैं यह चैट आगे नहीं बढ़ाऊँगा। मदद के लिए कृपया Dellivery सहायता से संपर्क करें। धन्यवाद।",
    hinglish:
      "Theek hai, main yeh chat aage nahi badhaunga. Help ke liye Dellivery support se contact kijiye. Thank you.",
    ta: "சரி, இந்த உரையாடலைத் தொடர மாட்டேன். உதவி தேவைப்பட்டால் Dellivery உதவி மையத்தைத் தொடர்பு கொள்ளுங்கள். நன்றி.",
  },
  offTopicRedirect: {
    en: "I can only help with your {brand} delivery. Would you like to reschedule it or update the address?",
    hi: "मैं सिर्फ आपकी {brand} डिलीवरी में मदद कर सकता हूँ। क्या आप डिलीवरी दोबारा तय करना चाहेंगे या पता बदलना चाहेंगे?",
    hinglish:
      "Main sirf aapki {brand} delivery mein madad kar sakta hoon. Kya aap delivery reschedule karna chahenge ya address update karna chahenge?",
    ta: "நான் உங்கள் {brand} டெலிவரிக்கு மட்டுமே உதவ முடியும். டெலிவரியை மீண்டும் திட்டமிட விரும்புகிறீர்களா அல்லது முகவரியை மாற்ற விரும்புகிறீர்களா?",
  },
  askDateSlot: {
    en: "Please tell us a day (today, tomorrow or day after) and a time: morning, afternoon or evening.",
    hi: "कृपया दिन बताइए (आज, कल या परसों) और समय: सुबह, दोपहर या शाम।",
    hinglish:
      "Please din batayein (aaj, kal ya parso) aur time: morning, afternoon ya evening.",
    ta: "தயவுசெய்து நாள் (இன்று, நாளை அல்லது நாளை மறுநாள்) மற்றும் நேரம்: காலை, மதியம் அல்லது மாலை என்று சொல்லுங்கள்.",
  },
  invalidDateSlot: {
    en: "We can only schedule delivery from today to 3 days ahead, not on Sunday, in the morning, afternoon or evening. Please pick another day or time.",
    hi: "हम आज से 3 दिन आगे तक, रविवार को छोड़कर, सुबह, दोपहर या शाम में डिलीवरी तय कर सकते हैं। कृपया दूसरा दिन या समय चुनें।",
    hinglish:
      "Hum aaj se 3 din aage tak, Sunday chhod kar, morning, afternoon ya evening mein delivery schedule kar sakte hain. Please dusra din ya time chunein.",
    ta: "இன்று முதல் 3 நாட்கள் வரை, ஞாயிறு தவிர, காலை, மதியம் அல்லது மாலையில் மட்டுமே டெலிவரி திட்டமிட முடியும். வேறு நாள் அல்லது நேரம் சொல்லுங்கள்.",
  },
  askPincode: {
    en: "Please share your 6-digit pincode.",
    hi: "कृपया 6 अंकों का पिनकोड भेजिए।",
    hinglish: "Please 6-digit pincode bhejiye.",
    ta: "தயவடையுங்கள் 6 இலக்க பின்கோடை அனுப்புங்கள்.",
  },
  confirmReattempt: {
    en: "Please confirm: {brand} delivery on {date} ({slot}). Reply YES to confirm, or tell us another day or time.",
    hi: "कृपया पुष्टि करें: {brand} डिलीवरी {date} को ({slot})। पुष्टि के लिए YES लिखें, या दूसरा दिन/समय बताएं।",
    hinglish:
      "Please confirm kijiye: {brand} delivery {date} ({slot}). Confirm karne ke liye YES likhein, ya dusra din/time batayein.",
    ta: "தயவுசெய்து உறுதிப்படுத்துங்கள்: {brand} டெலிவரி {date} ({slot}). உறுதிப்படுத்த YES என்று அனுப்புங்கள், அல்லது வேறு நாள்/நேரம் சொல்லுங்கள்.",
  },
  reattemptScheduled: {
    en: "Done — your {brand} delivery is scheduled for {date} ({slot}).",
    hi: "हो गया — आपकी {brand} डिलीवरी {date} ({slot}) के लिए तय है।",
    hinglish: "Ho gaya — aapki {brand} delivery {date} ({slot}) ke liye schedule hai.",
    ta: "முடிந்தது — உங்கள் {brand} டெலிவரி {date} ({slot}) க்கு திட்டமிடப்பட்டுள்ளது.",
  },
  confirmAddress: {
    en: "Please confirm the new address: {line1}, near {landmark}, {city} - {pincode}. Reply YES to confirm.",
    hi: "कृपया नया पता पुष्टि करें: {line1}, {landmark} के पास, {city} - {pincode}। पुष्टि के लिए YES लिखें।",
    hinglish:
      "Please naya address confirm kijiye: {line1}, {landmark} ke paas, {city} - {pincode}. Confirm karne ke liye YES likhein.",
    ta: "தயவுசெய்து புதிய முகவரியை உறுதிப்படுத்துங்கள்: {line1}, {landmark} அருகில், {city} - {pincode}. உறுதிப்படுத்த YES என்று அனுப்புங்கள்.",
  },
  addressUpdated: {
    en: "Done — your delivery address has been updated.",
    hi: "हो गया — आपका डिलीवरी पता अपडेट कर दिया गया है।",
    hinglish: "Ho gaya — aapka delivery address update ho gaya hai.",
    ta: "முடிந்தது — உங்கள் டெலிவரி முகவரி புதுப்பிக்கப்பட்டது.",
  },
  pincodeInvalid: {
    en: "That pincode doesn't look valid. Please send a 6-digit pincode.",
    hi: "यह पिनकोड सही नहीं लग रहा। कृपया 6 अंकों का पिनकोड भेजिए।",
    hinglish: "Yeh pincode sahi nahi lag raha. Please 6-digit pincode bhejiye.",
    ta: "இந்த பின்கோட் சரியாக இல்லை. தயவடையுங்கள் 6 இலக்க பின்கோடை அனுப்புங்கள்.",
  },
  pincodeUnserviceable: {
    en: "Sorry, we don't deliver to pincode {pincode}. Please share a different pincode.",
    hi: "क्षमा करें, हम पिनकोड {pincode} पर डिलीवरी नहीं करते। कृपया दूसरा पिनकोड बताइए।",
    hinglish: "Sorry, hum pincode {pincode} par deliver nahi karte. Please dusra pincode batayein.",
    ta: "மன்னிக்கவும், பின்கோட் {pincode} க்கு நாங்கள் டெலிவரி செய்யவில்லை. வேறு பின்கோடை அனுப்புங்கள்.",
  },
  askPrepaid: {
    en: "We can send a payment link so you can pay online instead of cash. Reply YES to get the link.",
    hi: "हम पेमेंट लिंक भेज सकते हैं ताकि आप कैश की जगह ऑनलाइन भुगतान कर सकें। लिंक के लिए YES लिखें।",
    hinglish:
      "Hum payment link bhej sakte hain taaki aap cash ki jagah online pay kar sakein. Link ke liye YES likhein.",
    ta: "கேஷுக்கு பதிலாக ஆன்லைனில் செலுத்த பேமெண்ட் லிங்க் அனுப்பலாம். லிங்க் வேண்டும் என்றால் YES என்று அனுப்புங்கள்.",
  },
  prepaidDone: {
    en: "Done — your order is now prepaid. The payment link will be sent to you.",
    hi: "हो गया — आपका ऑर्डर अब प्रीपेड है। पेमेंट लिंक आपको भेजा जाएगा।",
    hinglish: "Ho gaya — aapka order ab prepaid hai. Payment link aapko bheja jayega.",
    ta: "முடிந்தது — உங்கள் ஆர்டர் இப்போது ப்ரீபெய்டு. பேமெண்ட் லிங்க் அனுப்பப்படும்.",
  },
  confirmRto: {
    en: "Please confirm: you'd like us to cancel this order and return it. Reply YES to confirm.",
    hi: "कृपया पुष्टि करें: आप इस ऑर्डर को रद्द करके वापस भेजना चाहते हैं। पुष्टि के लिए YES लिखें।",
    hinglish:
      "Please confirm: aap is order ko cancel karke wapas bhejwana chahte hain. Confirm karne ke liye YES likhein.",
    ta: "தயவுசெய்து உறுதிப்படுத்துங்கள்: இந்த ஆர்டரை ரத்து செய்து திருப்பி அனுப்ப வேண்டும் என விரும்புகிறீர்களா? உறுதிப்படுத்த YES என்று அனுப்புங்கள்.",
  },
  rtoDone: {
    en: "Done — we've marked this order for return.",
    hi: "हो गया — हमने इस ऑर्डर को वापसी के लिए चिह्नित कर दिया है।",
    hinglish: "Ho gaya — humne is order ko return ke liye mark kar diya hai.",
    ta: "முடிந்தது — இந்த ஆர்டரை திருப்பி அனுப்புவதற்கு குறித்துள்ளோம்.",
  },
  genericError: {
    en: "Sorry, something went wrong while updating your delivery. Our team has been notified and will follow up.",
    hi: "क्षमा करें, आपकी डिलीवरी अपडेट करने में कुछ गलत हुआ। हमारी टीम को सूचित कर दिया गया है और वे संपर्क करेंगे।",
    hinglish:
      "Sorry, aapki delivery update karne mein kuch galat hua. Hamari team ko bata diya gaya hai aur woh follow up karegi.",
    ta: "மன்னிக்கவும், உங்கள் டெலிவரியை புதுப்பிப்பதில் சிக்கல் ஏற்பட்டது. எங்கள் குழுவுக்கு தெரிவிக்கப்பட்டுள்ளது, அவர்கள் தொடர்பு கொள்வார்கள்.",
  },
};

export type TemplateKey = keyof typeof templates;

export function formatMessage(
  template: string,
  language: SupportedLanguage,
  vars: Record<string, string> = {},
): string {
  return template.replace(/\{(\w+)\}/g, (_match, key: string) => vars[key] ?? "");
}

export function message(
  key: TemplateKey,
  language: SupportedLanguage,
  vars: Record<string, string> = {},
): string {
  const byLanguage = templates[key] ?? templates.genericError;
  return formatMessage(byLanguage[language] ?? byLanguage.en, language, vars);
}

export function slotLabel(language: SupportedLanguage, slot: ShippingSlot): string {
  const labels: Record<SupportedLanguage, Record<ShippingSlot, string>> = {
    en: { morning: "morning", afternoon: "afternoon", evening: "evening" },
    hi: { morning: "सुबह", afternoon: "दोपहर", evening: "शाम" },
    hinglish: { morning: "morning", afternoon: "afternoon", evening: "evening" },
    ta: { morning: "காலை", afternoon: "மதியம்", evening: "மாலை" },
  };
  return labels[language][slot];
}

export function greetingFor(
  reasonCode: string,
  language: SupportedLanguage,
  brand: string,
): string {
  if (reasonCode === "ADDRESS_ISSUE") {
    return message("addressGreeting", language, { brand });
  }
  if (reasonCode === "CUSTOMER_REFUSED") {
    return message("refusedGreeting", language, { brand });
  }
  if (reasonCode === "COD_NOT_READY") {
    return message("codGreeting", language, { brand });
  }
  return message("notReachableGreeting", language, { brand });
}

export function confirmReattempt(
  language: SupportedLanguage,
  vars: { brand: string; date: string; slot: ShippingSlot },
): string {
  return message("confirmReattempt", language, {
    brand: vars.brand,
    date: vars.date,
    slot: slotLabel(language, vars.slot),
  });
}

export function confirmAddress(
  language: SupportedLanguage,
  vars: { line1: string; landmark: string; city: string; pincode: string },
): string {
  return message("confirmAddress", language, vars);
}

export function reattemptScheduled(
  language: SupportedLanguage,
  vars: { brand: string; date: string; slot: ShippingSlot },
): string {
  return message("reattemptScheduled", language, {
    brand: vars.brand,
    date: vars.date,
    slot: slotLabel(language, vars.slot),
  });
}

export function pincodeUnserviceable(
  language: SupportedLanguage,
  pincode: string,
): string {
  return message("pincodeUnserviceable", language, { pincode });
}

export function reminderFor(language: SupportedLanguage, brand: string): string {
  return message("reminder", language, { brand });
}

export function offTopicRedirect(language: SupportedLanguage, brand: string): string {
  return message("offTopicRedirect", language, { brand });
}
