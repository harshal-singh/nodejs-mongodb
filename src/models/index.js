// @ts-check
//
// Model registry: re-exports every Mongoose model so callers can use
// `const { User, Policy } = require('./models')`.

const Agent = require('./Agent');
const User = require('./User');
const UserAccount = require('./UserAccount');
const LOB = require('./Lob');
const Carrier = require('./Carrier');
const Policy = require('./Policy');
const ScheduledMessage = require('./ScheduledMessage'); // job queue for deferred messages
const Message = require('./Message'); // messages inserted by the scheduler

module.exports = { Agent, User, UserAccount, LOB, Carrier, Policy, ScheduledMessage, Message };
