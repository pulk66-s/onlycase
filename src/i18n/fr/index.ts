import app from "./app";
import account from "./account";
import studio from "./studio";
import server from "./server";
import legal from "./legal";
import mail from "./mail";
import billing from "./billing";
import dashboard from "./dashboard";
import subscriptions from "./subscriptions";
import trades from "./trades";
import beta from "./beta";
import broadcasts from "./broadcasts";
import fx from "./fx";
import streaks from "./streaks";
import referrals from "./referrals";
import featureRequests from "./feature-requests";
import betaSpace from "./beta-space";
import landing from "./landing";
import creatorPages from "./creator-pages";
import quests from "./quests";
import help from "./help";
import adminScores from "./admin-scores";
import theme from "./theme";
import explore from "./explore";
import tips from "./tips";
import topCreators from "./top-creators";

/** French dictionary: English source text → French. Each area has its own file. */
export const fr: Record<string, string> = { ...app, ...account, ...studio, ...server, ...legal, ...mail, ...billing, ...dashboard, ...subscriptions, ...trades, ...beta, ...broadcasts, ...fx, ...streaks, ...referrals, ...featureRequests, ...betaSpace, ...landing, ...creatorPages, ...quests, ...help, ...adminScores, ...theme, ...tips, ...explore, ...topCreators };
