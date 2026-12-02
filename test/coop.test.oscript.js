// uses `aa-testkit` testing framework for AA tests. Docs can be found here `https://github.com/valyakin/aa-testkit`
// `mocha` standard functions and `expect` from `chai` are available globally
// `Testkit`, `Network`, `Nodes` and `Utils` from `aa-testkit` are available globally too
const path = require('path')
const { promisify } = require('util')
const fs = require('fs')
const objectHash = require("ocore/object_hash.js");
const parseOjson = require('ocore/formula/parse_ojson').parse

async function getAaAddress(aa_src) {
	return objectHash.getChash160(await promisify(parseOjson)(aa_src));
}

function wait(ms) {
	return new Promise(r => setTimeout(r, ms))
}


describe('COOP', function () {
	this.timeout(240000)

	before(async () => {

		this.network = await Network.create()
			.with.numberOfWitnesses(1)
			.with.agent({ governance_base: path.join(__dirname, '../governance.oscript') })
			.with.wallet({ alice: 1000e9 })
			.with.wallet({ bob: 1000e9 })
			.with.wallet({ carol: 1000e9 })
			.with.wallet({ messagingAttestor: 1e9 })
			.with.wallet({ realNameAttestor: 1e9 })
		//	.with.explorer()
			.run()
		
		this.alice = this.network.wallet.alice
		this.aliceAddress = await this.alice.getAddress()

		this.bob = this.network.wallet.bob
		this.bobAddress = await this.bob.getAddress()
		
		this.carol = this.network.wallet.carol
		this.carolAddress = await this.carol.getAddress()
		
		this.messagingAttestor = this.network.wallet.messagingAttestor
		this.messagingAttestorAddress = await this.messagingAttestor.getAddress()
		
		this.realNameAttestor = this.network.wallet.realNameAttestor
		this.realNameAttestorAddress = await this.realNameAttestor.getAddress()

		this.variables = {
			daily_locked_reward: 0.01,
			daily_liquid_reward: 0.001,
			bytes_reducer: 0.75,
			by_votes_share: 0.5,
			messaging_attestors: this.messagingAttestorAddress,
			real_name_attestors: this.realNameAttestorAddress,
			referrer_coop_deposit_reward_share: 0.02,
			referrer_bytes_deposit_reward_share: 0.01,
			referral_reward: 10e9,
			min_balance_instead_of_real_name: 50e9,
		}


		this.timetravel = async (shift = '1d') => {
			const { error, timestamp } = await this.network.timetravel({ shift })
			expect(error).to.be.null
			return Math.round(timestamp / 1000)
		}

		this.timetravelToDate = async (to) => {
			const { error, timestamp } = await this.network.timetravel({ to })
			expect(error).to.be.null
		}

		this.executeGetter = async (aa, getter, args = []) => {
			const { result, error } = await this.alice.executeGetter({
				aaAddress: aa,
				getter,
				args
			})
			if (error)
				console.log(error)
			expect(error).to.be.null
			return result
		}

		this.update_emissions = (timestamp) => {
			if (!timestamp) throw Error(`no timestamp`)
			const ceiling_price = 2 ** ((timestamp - this.launch_ts) / (365 * 24 * 3600))
			const elapsed_days = (timestamp - this.state.ts) / 24 / 3600
			const s = this.state.total_locked + this.state.total_locked_bytes / ceiling_price * this.variables.bytes_reducer;
			const new_locked_emissions = s * this.variables.daily_locked_reward * elapsed_days;
			const new_liquid_emissions = s * this.variables.daily_liquid_reward * elapsed_days;
			this.state.locked_emissions += new_locked_emissions;
			this.state.liquid_emissions += new_liquid_emissions;
			if (this.state.total_votes > 0 && this.state.total_votes_bal > 0) {
				this.state.locked_emissions_per_vote += new_locked_emissions / this.state.total_votes;
				this.state.liquid_emissions_per_vote += new_liquid_emissions / this.state.total_votes;
				this.state.locked_emissions_per_vb += new_locked_emissions / this.state.total_votes_bal;
				this.state.liquid_emissions_per_vb += new_liquid_emissions / this.state.total_votes_bal;
			}
			this.state.ts = timestamp;
		}

		this.update_user = (user, timestamp) => {
			if (!timestamp) throw Error(`no timestamp`)
			const ceiling_price = 2 ** ((timestamp - this.launch_ts) / (365 * 24 * 3600))
			const old_total_balance = user.total_balance;
			const new_locked_emissions_per_vote = this.state.locked_emissions_per_vote - user.last_locked_emissions_per_vote;
			const new_liquid_emissions_per_vote = this.state.liquid_emissions_per_vote - user.last_liquid_emissions_per_vote;
			const new_locked_emissions_per_vb = this.state.locked_emissions_per_vb - user.last_locked_emissions_per_vb;
			const new_liquid_emissions_per_vb = this.state.liquid_emissions_per_vb - user.last_liquid_emissions_per_vb;
			user.last_locked_emissions_per_vote = this.state.locked_emissions_per_vote;
			user.last_liquid_emissions_per_vote = this.state.liquid_emissions_per_vote;
			user.last_locked_emissions_per_vb = this.state.locked_emissions_per_vb;
			user.last_liquid_emissions_per_vb = this.state.liquid_emissions_per_vb;
			const votes = user.votes || 0;
			const user_new_locked_emissions = this.variables.by_votes_share * votes * new_locked_emissions_per_vote + (1 - this.variables.by_votes_share) * votes * old_total_balance * new_locked_emissions_per_vb;
			const user_new_liquid_emissions = this.variables.by_votes_share * votes * new_liquid_emissions_per_vote + (1 - this.variables.by_votes_share) * votes * old_total_balance * new_liquid_emissions_per_vb;
			user.balance += user_new_locked_emissions;
			if (!user.liquid_balance) user.liquid_balance = 0;
			user.liquid_balance += user_new_liquid_emissions;
			if (!user.locked_rewards) user.locked_rewards = 0;
			if (!user.liquid_rewards) user.liquid_rewards = 0;
			user.locked_rewards += user_new_locked_emissions;
			user.liquid_rewards += user_new_liquid_emissions;

			// increases thanks to emissions, decreases thanks to depreciation of bytes balance
			user.total_balance = user.balance + user.bytes_balance/ceiling_price * this.variables.bytes_reducer; 
			user.last_ts = timestamp;

			this.state.total_locked += user_new_locked_emissions;
			this.state.total_votes_bal += (user.total_balance - old_total_balance) * votes;
		};

		this.check_totals = () => {
			let users = [this.alice_profile]
			if (this.bob_profile) users.push(this.bob_profile)
			if (this.carol_profile) users.push(this.carol_profile)
			let total_locked = 0
			let total_locked_bytes = 0
			let total_votes = 0
			let total_votes_bal = 0
			for (let user of users) {
				total_locked += user.balance
				total_locked_bytes += user.bytes_balance
				total_votes += user.votes || 0
				total_votes_bal += (user.votes || 0) * user.total_balance
			}
			expect(this.state.total_locked).to.deepCloseTo(total_locked, 14)
			expect(this.state.total_locked_bytes).to.eq(total_locked_bytes)
			expect(this.state.total_votes).to.deepCloseTo(total_votes, 14)
			expect(this.state.total_votes_bal).to.deepCloseTo(total_votes_bal, 14)
		}


	})


	it('Deploy COOP AA', async () => {
		let coop = fs.readFileSync(path.join(__dirname, '../coop.oscript'), 'utf8');
		coop = coop.replace(/messaging_attestors: '[\w:]*'/, `messaging_attestors: '${this.messagingAttestorAddress}'`)
		coop = coop.replace(/real_name_attestors: '[\w:]*'/, `real_name_attestors: '${this.realNameAttestorAddress}'`)

		const { address, error } = await this.alice.deployAgent(coop)
		console.log(error)
		expect(error).to.be.null
		this.coop_aa = address
	})


	it('Alice defines the token', async () => {
		const { error: tf_error } = await this.network.timefreeze()
		expect(tf_error).to.be.null

		const { unit, error } = await this.alice.triggerAaWithData({
			toAddress: this.coop_aa,
			amount: 10000,
			data: {
				define: 1
			},
		})
		console.log({error, unit})
		expect(error).to.be.null
		expect(unit).to.be.validUnit

		const { response } = await this.network.getAaResponseToUnitOnNode(this.alice, unit)
		expect(response.response.error).to.be.undefined
		expect(response.bounced).to.be.false
		expect(response.response_unit).to.be.validUnit
	//	await this.network.witnessUntilStable(response.response_unit)

		this.asset = response.response.responseVars.asset

		const { vars } = await this.alice.readAAStateVars(this.coop_aa)
		this.governance_aa = vars.constants.governance_aa
		this.launch_ts = vars.constants.launch_ts
		expect(this.governance_aa).to.be.validAddress
		expect(this.launch_ts).to.be.eq(response.timestamp)
	})


	it('Alice tries to deposit while not being messaging-attested', async () => {
		const amount = 1e9
		const { unit, error } = await this.alice.triggerAaWithData({
			toAddress: this.coop_aa,
			amount: amount,
			data: {
				deposit: 1
			},
		})
		console.log({error, unit})
		expect(error).to.be.null
		expect(unit).to.be.validUnit

		const { response } = await this.network.getAaResponseToUnitOnNode(this.alice, unit)
		expect(response.bounced).to.be.true
		expect(response.response_unit).to.be.validUnit
		expect(response.response.error.message).to.eq("your address must be attested on a messaging service")
	})

	
	it('Attest alice for messaging', async () => {
		const { unit, error } = await this.messagingAttestor.sendMulti({
			messages: [{
				app: 'attestation',
				payload: {
					address: this.aliceAddress,
					profile: {
						username: 'alice',
						userId: '123',
					},
				}
			}],
		})
		expect(error).to.be.null
		expect(unit).to.be.validUnit
		await this.network.witnessUntilStable(unit)
	})


	it('Alice tries to deposit while not being real-name attested', async () => {
		const amount = 1e9
		const { unit, error } = await this.alice.triggerAaWithData({
			toAddress: this.coop_aa,
			amount: amount,
			data: {
				deposit: 1
			},
		})
		console.log({error, unit})
		expect(error).to.be.null
		expect(unit).to.be.validUnit

		const { response } = await this.network.getAaResponseToUnitOnNode(this.alice, unit)
		expect(response.bounced).to.be.true
		expect(response.response_unit).to.be.validUnit
		expect(response.response.error.message).to.eq(`your address must be real-name attested or you should deposit at least ${this.variables.min_balance_instead_of_real_name / 1e9} COOP`)
	})


	it('Attest the real name of alice', async () => {
		const { unit, error } = await this.realNameAttestor.sendMulti({
			messages: [{
				app: 'attestation',
				payload: {
					address: this.aliceAddress,
					profile: {
						user_id: 'aaaa',
					},
				}
			}],
		})
		expect(error).to.be.null
		expect(unit).to.be.validUnit
		await this.network.witnessUntilStable(unit)
	})


	it('Alice tries to deposit while indicating herself as referrer', async () => {
		const amount = 1e9
		const { unit, error } = await this.alice.triggerAaWithData({
			toAddress: this.coop_aa,
			amount: amount,
			data: {
				deposit: 1,
				ref: this.aliceAddress,
			},
		})
		console.log({error, unit})
		expect(error).to.be.null
		expect(unit).to.be.validUnit

		const { response } = await this.network.getAaResponseToUnitOnNode(this.alice, unit)
		expect(response.bounced).to.be.true
		expect(response.response_unit).to.be.validUnit
		expect(response.response.error.message).to.eq("referrer doesn't exist")
	})


	it('Alice deposits', async () => {
		const amount = 10e9
		console.log(`paying ${amount/1e9} GB`)

		const { unit, error } = await this.alice.triggerAaWithData({
			toAddress: this.coop_aa,
			amount: amount + 10_000,
			data: {
				deposit: 1
			},
		})
		console.log({error, unit})
		expect(error).to.be.null
		expect(unit).to.be.validUnit

		const { response } = await this.network.getAaResponseToUnitOnNode(this.alice, unit)
		expect(response.response.error).to.be.undefined
		expect(response.bounced).to.be.false
		expect(response.response_unit).to.be.null
		expect(response.response.responseVars.message).to.eq("Deposited")
		const unlock_date = new Date((response.timestamp + 365 * 24 * 3600) * 1000).toISOString().substring(0, 10)
		const today = new Date(response.timestamp * 1000).toISOString().substring(0, 10)
		expect(response.response.responseVars.unlock_date).to.eq(unlock_date)

		this.total_locked_bytes = amount
		this.alice_profile = {
			balance: 0,
			bytes_balance: amount,
			total_balance: amount * this.variables.bytes_reducer,
			unlock_date,
			reg_date: today,
			reg_ts: response.timestamp,
			last_ts: response.timestamp,
			last_locked_emissions_per_vote: 0,
			last_liquid_emissions_per_vote: 0,
			last_locked_emissions_per_vb: 0,
			last_liquid_emissions_per_vb: 0,
			liquid_balance: 0,
			liquid_rewards: 0,
			locked_rewards: 0,
		}

		this.state = {
			total_locked: 0,
			total_locked_bytes: amount,
			total_votes: 0,
			total_votes_bal: 0,
			locked_emissions: 0,
			liquid_emissions: 0,
			locked_emissions_per_vote: 0,
			liquid_emissions_per_vote: 0,
			locked_emissions_per_vb: 0,
			liquid_emissions_per_vb: 0,
			ts: response.timestamp,
		}

		const { vars } = await this.alice.readAAStateVars(this.coop_aa)
		expect(vars['user_' + this.aliceAddress]).to.deep.eq(this.alice_profile)
		expect(vars['rn_address_aaaa']).to.eq(this.aliceAddress)
		expect(vars.state).to.deep.eq(this.state)
	})


	it('Attest bob for messaging', async () => {
		const { unit, error } = await this.messagingAttestor.sendMulti({
			messages: [{
				app: 'attestation',
				payload: {
					address: this.bobAddress,
					profile: {
						username: 'bob',
						userId: '456',
					},
				}
			}],
		})
		expect(error).to.be.null
		expect(unit).to.be.validUnit
		await this.network.witnessUntilStable(unit)
	})


	it('Bob deposits 50.1 GB without real-name attestation', async () => {
		const amount = 50.1e9
		console.log(`paying ${amount/1e9} GB`)

		const { unit, error } = await this.bob.triggerAaWithData({
			toAddress: this.coop_aa,
			amount: amount + 10_000,
			data: {
				deposit: 1
			},
		})
		console.log({error, unit})
		expect(error).to.be.null
		expect(unit).to.be.validUnit

		const { response } = await this.network.getAaResponseToUnitOnNode(this.bob, unit)
		expect(response.response.error).to.be.undefined
		expect(response.bounced).to.be.false
		expect(response.response_unit).to.be.null
		expect(response.response.responseVars.message).to.eq("Deposited")
		const unlock_date = new Date((response.timestamp + 365 * 24 * 3600) * 1000).toISOString().substring(0, 10)
		const today = new Date(response.timestamp * 1000).toISOString().substring(0, 10)
		expect(response.response.responseVars.unlock_date).to.eq(unlock_date)

		this.total_locked_bytes += amount
		this.bob_profile = {
			balance: 0,
			bytes_balance: amount,
			total_balance: amount * this.variables.bytes_reducer,
			unlock_date,
			reg_date: today,
			reg_ts: response.timestamp,
			last_ts: response.timestamp,
			last_locked_emissions_per_vote: 0,
			last_liquid_emissions_per_vote: 0,
			last_locked_emissions_per_vb: 0,
			last_liquid_emissions_per_vb: 0,
			liquid_balance: 0,
			liquid_rewards: 0,
			locked_rewards: 0,
		}

		this.state.total_locked_bytes += amount

		const { vars } = await this.alice.readAAStateVars(this.coop_aa)
		expect(vars['user_' + this.bobAddress]).to.deep.eq(this.bob_profile)
		expect(vars.state).to.deep.eq(this.state)
	})




	it('Alice extends the term', async () => {
		const term = 500

		const { unit, error } = await this.alice.triggerAaWithData({
			toAddress: this.coop_aa,
			amount: 10_000,
			data: {
				deposit: 1,
				term,
			},
		})
		console.log({error, unit})
		expect(error).to.be.null
		expect(unit).to.be.validUnit

		const { response } = await this.network.getAaResponseToUnitOnNode(this.alice, unit)
		expect(response.response.error).to.be.undefined
		expect(response.bounced).to.be.false
		expect(response.response_unit).to.be.null
		expect(response.response.responseVars.message).to.be.undefined
		const unlock_date = new Date((response.timestamp + term * 24 * 3600) * 1000).toISOString().substring(0, 10)
		expect(response.response.responseVars.unlock_date).to.eq(unlock_date)

		this.alice_profile.unlock_date = unlock_date

		const { vars } = await this.alice.readAAStateVars(this.coop_aa)
		expect(vars['user_' + this.aliceAddress]).to.deep.eq(this.alice_profile)
		expect(vars.state).to.deep.eq(this.state)
	})


	it('Bob extends the term', async () => {
		const term = 500

		const { unit, error } = await this.bob.triggerAaWithData({
			toAddress: this.coop_aa,
			amount: 10_000,
			data: {
				deposit: 1,
				term,
			},
		})
		console.log({error, unit})
		expect(error).to.be.null
		expect(unit).to.be.validUnit

		const { response } = await this.network.getAaResponseToUnitOnNode(this.bob, unit)
		expect(response.response.error).to.be.undefined
		expect(response.bounced).to.be.false
		expect(response.response_unit).to.be.null
		expect(response.response.responseVars.message).to.be.undefined
		const unlock_date = new Date((response.timestamp + term * 24 * 3600) * 1000).toISOString().substring(0, 10)
		expect(response.response.responseVars.unlock_date).to.eq(unlock_date)

		this.bob_profile.unlock_date = unlock_date

		const { vars } = await this.bob.readAAStateVars(this.coop_aa)
		expect(vars['user_' + this.bobAddress]).to.deep.eq(this.bob_profile)
		expect(vars.state).to.deep.eq(this.state)
	})


	it('Alice votes for Bob', async () => {
		const strength = 2.5

		const { unit, error } = await this.alice.triggerAaWithData({
			toAddress: this.coop_aa,
			amount: 10_000,
			data: {
				vote: 1,
				for: this.bobAddress,
				strength,
			},
		})
		console.log({error, unit})
		expect(error).to.be.null
		expect(unit).to.be.validUnit

		const { response } = await this.network.getAaResponseToUnitOnNode(this.alice, unit)
		expect(response.response.error).to.be.undefined
		expect(response.bounced).to.be.false
		expect(response.response_unit).to.be.null
		expect(response.response.responseVars.message).to.be.eq('Voted')

		const bob_votes = strength * Math.sqrt(this.alice_profile.total_balance)
		const alice_votes = 3 * Math.sqrt(this.alice_profile.total_balance)
		this.bob_profile.votes = bob_votes
		this.alice_profile.votes = alice_votes
		this.state.total_votes = alice_votes + bob_votes
		this.state.total_votes_bal = alice_votes * this.alice_profile.total_balance + bob_votes * this.bob_profile.total_balance

		const { vars } = await this.alice.readAAStateVars(this.coop_aa)
		expect(vars['vote_' + this.aliceAddress + '_' + this.bobAddress]).to.deepCloseTo({ votes: bob_votes, strength: strength, ts: response.timestamp }, 14)
		expect(vars['vote_' + this.aliceAddress + '_' + this.aliceAddress]).to.deepCloseTo({ votes: alice_votes, strength: 3, ts: response.timestamp }, 14)
		expect(vars['user_' + this.aliceAddress]).to.deepCloseTo(this.alice_profile, 14)
		expect(vars['user_' + this.bobAddress]).to.deepCloseTo(this.bob_profile, 14)
		expect(vars.state).to.deepCloseTo(this.state, 14)
		this.check_totals()
	})


	it('Alice votes for Bob again after 1 day', async () => {
		const timestamp = await this.timetravel('1d')
		this.update_emissions(timestamp)
		this.update_user(this.alice_profile, timestamp)
		this.update_user(this.bob_profile, timestamp)
		expect(this.alice_profile.liquid_balance).to.be.gt(0)
		expect(this.bob_profile.liquid_balance).to.be.gt(0)
		this.check_totals()

		const strength = 1.5

		const { unit, error } = await this.alice.triggerAaWithData({
			toAddress: this.coop_aa,
			amount: 10_000,
			data: {
				vote: 1,
				for: this.bobAddress,
				strength,
			},
		})
		console.log({error, unit})
		expect(error).to.be.null
		expect(unit).to.be.validUnit

		const { response } = await this.network.getAaResponseToUnitOnNode(this.alice, unit)
		expect(response.response.error).to.be.undefined
		expect(response.bounced).to.be.false
		expect(response.response_unit).to.be.null
		expect(response.response.responseVars.message).to.be.eq('Voted')

		const bob_votes = strength * Math.sqrt(this.alice_profile.total_balance)
		const alice_votes = 3 * Math.sqrt(this.alice_profile.total_balance)
		const delta_bob_votes = bob_votes - this.bob_profile.votes
		const delta_alice_votes = alice_votes - this.alice_profile.votes
		expect(delta_bob_votes).to.be.lt(0) // thanks to smaller strength
		expect(delta_alice_votes).to.be.gt(0) // thanks to emissions
		this.bob_profile.votes = bob_votes
		this.alice_profile.votes = alice_votes
		this.state.total_votes += delta_bob_votes + delta_alice_votes
		this.state.total_votes_bal = alice_votes * this.alice_profile.total_balance + bob_votes * this.bob_profile.total_balance

		const { vars } = await this.alice.readAAStateVars(this.coop_aa)
		expect(vars['vote_' + this.aliceAddress + '_' + this.bobAddress]).to.deepCloseTo({ votes: bob_votes, strength: strength, ts: response.timestamp }, 14)
		expect(vars['vote_' + this.aliceAddress + '_' + this.aliceAddress]).to.deepCloseTo({ votes: alice_votes, strength: 3, ts: response.timestamp }, 14)
		expect(vars['user_' + this.aliceAddress]).to.deepCloseTo(this.alice_profile, 14)
		expect(vars['user_' + this.bobAddress]).to.deepCloseTo(this.bob_profile, 14)
		expect(vars.state).to.deepCloseTo(this.state, 13)
		this.check_totals()

		this.alice_to_bob_votes = bob_votes
	})


	it('Bob claims after 10 days', async () => {
		const timestamp = await this.timetravel('10d')
		this.update_emissions(timestamp)
		this.update_user(this.bob_profile, timestamp)
		expect(this.bob_profile.liquid_balance).to.be.gt(0)
		this.check_totals()

		const restake_percent = 10
		const claimed_amount = Math.floor(this.bob_profile.liquid_balance * (1 - restake_percent/100))
		const restaked_amount = this.bob_profile.liquid_balance * restake_percent/100

		const { unit, error } = await this.bob.triggerAaWithData({
			toAddress: this.coop_aa,
			amount: 10_000,
			data: {
				claim: 1,
				restake_percent,
			},
		})
		console.log({error, unit})
		expect(error).to.be.null
		expect(unit).to.be.validUnit

		const { response } = await this.network.getAaResponseToUnitOnNode(this.bob, unit)
		expect(response.response.error).to.be.undefined
		expect(response.bounced).to.be.false
		expect(response.response_unit).to.be.validUnit
		expect(response.response.responseVars.message).to.be.eq('Claimed')

		const { unitObj } = await this.bob.getUnitInfo({ unit: response.response_unit })
		console.log(Utils.getExternalPayments(unitObj))
		expect(Utils.getExternalPayments(unitObj)).to.deep.equalInAnyOrder([
			{
				asset: this.asset,
				address: this.bobAddress,
				amount: claimed_amount,
			},
		])
		
		this.bob_liquid = claimed_amount
		this.bob_profile.liquid_balance = 0
		this.bob_profile.balance += restaked_amount
		this.bob_profile.total_balance += restaked_amount
		this.state.total_locked += restaked_amount
		this.state.total_votes_bal += restaked_amount * this.bob_profile.votes

		const { vars } = await this.bob.readAAStateVars(this.coop_aa)
		expect(vars['user_' + this.aliceAddress]).to.deepCloseTo(this.alice_profile, 14)
		expect(vars['user_' + this.bobAddress]).to.deepCloseTo(this.bob_profile, 14)
		expect(vars.state).to.deepCloseTo(this.state, 13)
		this.check_totals()
	})



	it("Alice votes for changing the messaging attestors", async () => {
		const timestamp = await this.timetravel('0d')
		const sqrt_balance = Math.sqrt(this.alice_profile.total_balance)

		const name = 'messaging_attestors'
		const value = this.messagingAttestorAddress + ':' + this.bobAddress
		const { unit, error } = await this.alice.triggerAaWithData({
			toAddress: this.governance_aa,
			amount: 10000,
			data: {
				name,
				value,
			},
		})
		console.log({error, unit})
		expect(error).to.be.null
		expect(unit).to.be.validUnit

		const { response } = await this.network.getAaResponseToUnitOnNode(this.alice, unit)
		console.log(response.response.error)
		expect(response.response.error).to.be.undefined
		expect(response.bounced).to.be.false
		expect(response.response_unit).to.be.null

		const { vars: coop_vars } = await this.alice.readAAStateVars(this.coop_aa)
		expect(coop_vars['variables']).to.be.undefined

		const { vars } = await this.alice.readAAStateVars(this.governance_aa)
		expect(vars['support_' + name + '_' + value]).to.deepCloseTo(sqrt_balance, 14)
		expect(vars['leader_' + name]).to.eq(value)
		expect(vars['challenging_period_start_ts_' + name]).to.eq(response.timestamp)
		expect(vars['choice_' + this.aliceAddress + '_' + name]).to.eq(value)
		expect(vars['votes_' + this.aliceAddress]).deepCloseTo({
			messaging_attestors: {
				value,
				sqrt_balance,
			},
		}, 14)

	})


	it("Alice commits the new messaging attestors", async () => {
		await this.timetravel('4d')
		const name = 'messaging_attestors'
		const value = this.messagingAttestorAddress + ':' + this.bobAddress
		const { unit, error } = await this.alice.triggerAaWithData({
			toAddress: this.governance_aa,
			amount: 10000,
			data: {
				name,
				commit: 1,
			},
		})
		console.log({error, unit})
		expect(error).to.be.null
		expect(unit).to.be.validUnit

		const { response } = await this.network.getAaResponseToUnitOnNode(this.alice, unit)
		console.log(response.response.error)
		expect(response.response.error).to.be.undefined
		expect(response.bounced).to.be.false
		expect(response.response_unit).to.be.validUnit

		const { vars } = await this.alice.readAAStateVars(this.governance_aa)
		expect(vars[name]).to.eq(value)

		this.variables.messaging_attestors = value
		const { vars: coop_vars } = await this.alice.readAAStateVars(this.coop_aa)
		expect(coop_vars.variables).to.deep.eq(this.variables)

	})


	it('Bob sends some COOP to Carol', async () => {
		const amount = Math.floor(this.bob_liquid / 2)
		const { unit, error } = await this.bob.sendMulti({
			to_address: this.carolAddress,
			amount,
			asset: this.asset,
		})
		expect(error).to.be.null
		expect(unit).to.be.validUnit

		this.carol_liquid = amount
		this.bob_liquid -= amount
	})


	it('Attest carol for messaging, Bob is the attestor', async () => {
		const { unit, error } = await this.bob.sendMulti({
			messages: [{
				app: 'attestation',
				payload: {
					address: this.carolAddress,
					profile: {
						username: 'carol',
					},
				}
			}],
		})
		expect(error).to.be.null
		expect(unit).to.be.validUnit
		await this.network.witnessUntilStable(unit)
	})


	it('Attest the real name of carol', async () => {
		const { unit, error } = await this.realNameAttestor.sendMulti({
			messages: [{
				app: 'attestation',
				payload: {
					address: this.carolAddress,
					profile: {
						user_id: 'cccccc',
					},
				}
			}],
		})
		expect(error).to.be.null
		expect(unit).to.be.validUnit
		await this.network.witnessUntilStable(unit)
	})


	it('Carol deposits with Bob as referrer', async () => {
		const timestamp = await this.timetravel('0d')
		this.update_emissions(timestamp)
		// Snapshot Bob before the referral bonus increases his balance. The AA does not
		// checkpoint Bob's emission indices before mutating his total_balance.
		this.referralSnapshot = {
			timestamp,
			oldTotalBalance: this.bob_profile.total_balance,
			oldLastLiquidPerVote: this.bob_profile.last_liquid_emissions_per_vote,
			oldLastLiquidPerVb: this.bob_profile.last_liquid_emissions_per_vb,
			oldLastLockedPerVote: this.bob_profile.last_locked_emissions_per_vote,
			oldLastLockedPerVb: this.bob_profile.last_locked_emissions_per_vb,
			currentLiquidPerVote: this.state.liquid_emissions_per_vote,
			currentLiquidPerVb: this.state.liquid_emissions_per_vb,
			currentLockedPerVote: this.state.locked_emissions_per_vote,
			currentLockedPerVb: this.state.locked_emissions_per_vb,
			votes: this.bob_profile.votes,
			byVotesShare: this.variables.by_votes_share,
		}
		this.check_totals()
		const term = 500
		const amount = this.carol_liquid
		const capped_referral_reward = Math.min(amount, 10e9)
		console.log(`paying ${amount/1e9} COOP`)

		const { unit, error } = await this.carol.sendMulti({
			outputs_by_asset: {
				[this.asset]: [{ address: this.coop_aa, amount: amount }],
				base: [{ address: this.coop_aa, amount: 10_000 }],
			},
			messages: [{
				app: 'data',
				payload: {
					deposit: 1,
					term,
					ref: this.bobAddress,
				}
			}],
			spend_unconfirmed: 'all',
		})
		console.log({error, unit})
		expect(error).to.be.null
		expect(unit).to.be.validUnit

		const { response } = await this.network.getAaResponseToUnitOnNode(this.carol, unit)
		expect(response.response.error).to.be.undefined
		expect(response.bounced).to.be.false
		expect(response.response_unit).to.be.validUnit
		expect(response.response.responseVars.message).to.eq("Deposited")
		const unlock_date = new Date((response.timestamp + term * 24 * 3600) * 1000).toISOString().substring(0, 10)
		const today = new Date(response.timestamp * 1000).toISOString().substring(0, 10)
		expect(response.response.responseVars.unlock_date).to.eq(unlock_date)

		this.total_locked += amount + 2 * capped_referral_reward
		this.carol_profile = {
			balance: amount + capped_referral_reward,
			bytes_balance: 0,
			liquid_balance: 0,
			total_balance: amount + capped_referral_reward,
			locked_rewards: 0,
			liquid_rewards: 0,
			unlock_date,
			reg_date: today,
			reg_ts: response.timestamp,
			last_ts: response.timestamp,
			ref: this.bobAddress,
			last_locked_emissions_per_vote: this.state.locked_emissions_per_vote,
			last_liquid_emissions_per_vote: this.state.liquid_emissions_per_vote,
			last_locked_emissions_per_vb: this.state.locked_emissions_per_vb,
			last_liquid_emissions_per_vb: this.state.liquid_emissions_per_vb,
		}
		this.bob_profile.referred_users = 1
		this.bob_profile.referral_rewards = capped_referral_reward
		this.bob_profile.balance += capped_referral_reward
		this.bob_profile.total_balance += capped_referral_reward
		this.state.total_referral_rewards = 2 * capped_referral_reward
		this.state.total_locked += amount + 2 * capped_referral_reward
		this.state.total_votes_bal += capped_referral_reward * this.bob_profile.votes
		this.ts = response.timestamp

		const { vars } = await this.carol.readAAStateVars(this.coop_aa)
		expect(vars['user_' + this.carolAddress]).to.deepCloseTo(this.carol_profile, 14)
		expect(vars['user_' + this.bobAddress]).to.deepCloseTo(this.bob_profile, 14)
		expect(vars.state).to.deepCloseTo(this.state, 13)
		this.check_totals()

		const ref_deposit_reward = Math.floor(amount * this.variables.referrer_coop_deposit_reward_share)
		this.bob_liquid += ref_deposit_reward

		const { unitObj } = await this.carol.getUnitInfo({ unit: response.response_unit })
		console.log(Utils.getExternalPayments(unitObj))
		expect(Utils.getExternalPayments(unitObj)).to.deep.equalInAnyOrder([
			{
				asset: this.asset,
				address: this.bobAddress,
				amount: ref_deposit_reward,
			},
		])

	})


	it('Bob claims referral-period emissions and exposes retroactive balance weighting', async () => {
		const snap = this.referralSnapshot
		expect(snap).to.exist
		const expectedLiquidAtOldBalance =
			snap.byVotesShare * snap.votes * (snap.currentLiquidPerVote - snap.oldLastLiquidPerVote) +
			(1 - snap.byVotesShare) * snap.votes * snap.oldTotalBalance * (snap.currentLiquidPerVb - snap.oldLastLiquidPerVb)
		const expectedLockedAtOldBalance =
			snap.byVotesShare * snap.votes * (snap.currentLockedPerVote - snap.oldLastLockedPerVote) +
			(1 - snap.byVotesShare) * snap.votes * snap.oldTotalBalance * (snap.currentLockedPerVb - snap.oldLastLockedPerVb)
		const referralBalanceIncrease = this.bob_profile.total_balance - snap.oldTotalBalance
		const retroactiveLiquidExcess =
			(1 - snap.byVotesShare) * snap.votes * referralBalanceIncrease * (snap.currentLiquidPerVb - snap.oldLastLiquidPerVb)
		const retroactiveLockedExcess =
			(1 - snap.byVotesShare) * snap.votes * referralBalanceIncrease * (snap.currentLockedPerVb - snap.oldLastLockedPerVb)

		expect(referralBalanceIncrease).to.be.gt(0)
		expect(retroactiveLiquidExcess).to.be.gt(0)
		expect(retroactiveLockedExcess).to.be.gt(0)

		// Independently calculate the helper's current-balance accrual before applying it.
		const preUpdateLiquidBalance = this.bob_profile.liquid_balance || 0
		const preUpdateLockedRewards = this.bob_profile.locked_rewards || 0
		const deltaLiquidPerVote = this.state.liquid_emissions_per_vote - this.bob_profile.last_liquid_emissions_per_vote
		const deltaLiquidPerVb = this.state.liquid_emissions_per_vb - this.bob_profile.last_liquid_emissions_per_vb
		const directActualLiquid = preUpdateLiquidBalance +
			this.variables.by_votes_share * this.bob_profile.votes * deltaLiquidPerVote +
			(1 - this.variables.by_votes_share) * this.bob_profile.votes * this.bob_profile.total_balance * deltaLiquidPerVb
		console.log('REFERRAL_PRECLAIM_DIAGNOSTIC', JSON.stringify({
			oldBalance: snap.oldTotalBalance,
			newBalance: this.bob_profile.total_balance,
			votesSnapshot: snap.votes,
			votesCurrent: this.bob_profile.votes,
			shareSnapshot: snap.byVotesShare,
			shareCurrent: this.variables.by_votes_share,
			oldLiquidBalance: preUpdateLiquidBalance,
			oldPerVote: snap.oldLastLiquidPerVote,
			currentPerVote: this.state.liquid_emissions_per_vote,
			oldPerVb: snap.oldLastLiquidPerVb,
			currentPerVb: this.state.liquid_emissions_per_vb,
			baseline: expectedLiquidAtOldBalance,
			predictedExcess: retroactiveLiquidExcess,
			directActual: directActualLiquid,
		}))
		this.update_user(this.bob_profile, snap.timestamp)
		const actualLockedAccrual = this.bob_profile.locked_rewards - preUpdateLockedRewards
		expect(this.bob_profile.liquid_balance).to.be.closeTo(directActualLiquid, 1e-5)
		expect(this.bob_profile.liquid_balance).to.be.gt(expectedLiquidAtOldBalance)
		expect(actualLockedAccrual).to.be.closeTo(expectedLockedAtOldBalance + retroactiveLockedExcess, 1e-5)
		expect(actualLockedAccrual).to.be.gt(expectedLockedAtOldBalance)

		const claimed_amount = Math.floor(this.bob_profile.liquid_balance)
		expect(claimed_amount).to.be.gt(Math.floor(expectedLiquidAtOldBalance))
		const { unit, error } = await this.bob.triggerAaWithData({
			toAddress: this.coop_aa,
			amount: 10_000,
			data: { claim: 1 },
		})
		expect(error).to.be.null
		expect(unit).to.be.validUnit
		const { response } = await this.network.getAaResponseToUnitOnNode(this.bob, unit)
		expect(response.response.error).to.be.undefined
		expect(response.bounced).to.be.false
		expect(response.response_unit).to.be.validUnit
		expect(response.response.responseVars.message).to.eq('Claimed')
		const { unitObj } = await this.bob.getUnitInfo({ unit: response.response_unit })
		const payments = Utils.getExternalPayments(unitObj)
		expect(payments).to.deep.equalInAnyOrder([{
			asset: this.asset,
			address: this.bobAddress,
			amount: claimed_amount,
		}])
		console.log('REFERRAL_RETROACTIVE_METRICS', JSON.stringify({
			old_referrer_balance: snap.oldTotalBalance,
			new_referrer_balance: this.bob_profile.total_balance,
			referral_balance_increase: referralBalanceIncrease,
			by_votes_share: snap.byVotesShare,
			baseline_liquid_reward: expectedLiquidAtOldBalance,
			actual_liquid_reward: this.bob_profile.liquid_balance,
			retroactive_liquid_excess: retroactiveLiquidExcess,
			baseline_locked_reward: expectedLockedAtOldBalance,
			actual_locked_accrual_for_interval: actualLockedAccrual,
			cumulative_locked_rewards_after_update: this.bob_profile.locked_rewards,
			retroactive_locked_excess: retroactiveLockedExcess,
			claimed_liquid_payment: claimed_amount,
		}))
		this.bob_liquid += claimed_amount
		this.bob_profile.liquid_balance = 0
		const { vars } = await this.bob.readAAStateVars(this.coop_aa)
		expect(vars['user_' + this.bobAddress]).to.deepCloseTo(this.bob_profile, 13)
		expect(vars.state).to.deepCloseTo(this.state, 13)
		this.check_totals()
	})


	it('Carol votes for Alice after 30 days', async () => {
		const timestamp = await this.timetravel('30d')
		this.update_emissions(timestamp)
		this.update_user(this.carol_profile, timestamp)
		this.update_user(this.alice_profile, timestamp)
		expect(this.alice_profile.liquid_balance).to.be.gt(0)
		expect(this.carol_profile.liquid_balance).to.be.eq(0)
		this.check_totals()

		const strength = 3

		const { unit, error } = await this.carol.triggerAaWithData({
			toAddress: this.coop_aa,
			amount: 10_000,
			data: {
				vote: 1,
				for: this.aliceAddress,
				strength,
			},
		})
		console.log({error, unit})
		expect(error).to.be.null
		expect(unit).to.be.validUnit

		const { response } = await this.network.getAaResponseToUnitOnNode(this.carol, unit)
		expect(response.response.error).to.be.undefined
		expect(response.bounced).to.be.false
		expect(response.response_unit).to.be.null
		expect(response.response.responseVars.message).to.be.eq('Voted')

		const alice_votes = strength * Math.sqrt(this.carol_profile.total_balance)
		const carol_votes = 3 * Math.sqrt(this.carol_profile.total_balance)
		this.alice_profile.votes += alice_votes
		this.carol_profile.votes = carol_votes
		this.state.total_votes += alice_votes + carol_votes
		this.state.total_votes_bal += carol_votes * this.carol_profile.total_balance + alice_votes * this.alice_profile.total_balance

		const { vars } = await this.carol.readAAStateVars(this.coop_aa)
		expect(vars['vote_' + this.carolAddress + '_' + this.carolAddress]).to.deepCloseTo({ votes: carol_votes, strength: 3, ts: response.timestamp }, 14)
		expect(vars['vote_' + this.carolAddress + '_' + this.aliceAddress]).to.deepCloseTo({ votes: alice_votes, strength: strength, ts: response.timestamp }, 14)
		expect(vars['user_' + this.aliceAddress]).to.deepCloseTo(this.alice_profile, 14)
		expect(vars['user_' + this.carolAddress]).to.deepCloseTo(this.carol_profile, 14)
		expect(vars.state).to.deepCloseTo(this.state, 13)
		this.check_totals()
	})


	it('Bob votes for Carol after 60 days and deletes the expired alice-to-bob vote', async () => {
		const timestamp = await this.timetravel('60d')
		this.update_emissions(timestamp)

		// delete the old alice-to-bob vote
		this.bob_profile.votes -= this.alice_to_bob_votes
		this.state.total_votes -= this.alice_to_bob_votes
		this.state.total_votes_bal -= this.alice_to_bob_votes * this.bob_profile.total_balance

		this.update_user(this.bob_profile, timestamp)
		this.update_user(this.carol_profile, timestamp)
		expect(this.carol_profile.liquid_balance).to.be.gt(0)
		expect(this.bob_profile.liquid_balance).to.be.eq(0)
		this.check_totals()

		const strength = 1.5

		const { unit, error } = await this.bob.triggerAaWithData({
			toAddress: this.coop_aa,
			amount: 10_000,
			data: {
				vote: 1,
				for: this.carolAddress,
				strength,
				delete_expired_votes: {
					[this.aliceAddress]: this.bobAddress,
				},
			},
		})
		console.log({error, unit})
		expect(error).to.be.null
		expect(unit).to.be.validUnit

		const { response } = await this.network.getAaResponseToUnitOnNode(this.bob, unit)
		expect(response.response.error).to.be.undefined
		expect(response.bounced).to.be.false
		expect(response.response_unit).to.be.null
		expect(response.response.responseVars.message).to.be.eq('Voted')

		const carol_votes = strength * Math.sqrt(this.bob_profile.total_balance)
		const bob_votes = 3 * Math.sqrt(this.bob_profile.total_balance)
		this.bob_profile.votes += bob_votes
		this.carol_profile.votes += carol_votes
		this.state.total_votes += bob_votes + carol_votes
		this.state.total_votes_bal += carol_votes * this.carol_profile.total_balance + bob_votes * this.bob_profile.total_balance

		const { vars } = await this.bob.readAAStateVars(this.coop_aa)
		expect(vars['vote_' + this.aliceAddress + '_' + this.bobAddress]).to.be.undefined
		expect(vars['vote_' + this.bobAddress + '_' + this.bobAddress]).to.deepCloseTo({ votes: bob_votes, strength: 3, ts: response.timestamp }, 14)
		expect(vars['vote_' + this.bobAddress + '_' + this.carolAddress]).to.deepCloseTo({ votes: carol_votes, strength: strength, ts: response.timestamp }, 14)
		expect(vars['user_' + this.carolAddress]).to.deepCloseTo(this.carol_profile, 14)
		expect(vars['user_' + this.bobAddress]).to.deepCloseTo(this.bob_profile, 14)
		expect(vars.state).to.deepCloseTo(this.state, 13)
		this.check_totals()
	})


	it("Carol votes for changing the by-votes share", async () => {
		const timestamp = await this.timetravel('0d')
		const ceiling_price = 2 ** ((timestamp - this.launch_ts) / 365 / 24 / 3600)
		const balance = this.carol_profile.bytes_balance / ceiling_price * this.variables.bytes_reducer + this.carol_profile.balance
		const sqrt_balance = Math.sqrt(balance)

		const name = 'by_votes_share'
		const value = 0.3
		const { unit, error } = await this.carol.triggerAaWithData({
			toAddress: this.governance_aa,
			amount: 10000,
			data: {
				name,
				value,
			},
		})
		console.log({error, unit})
		expect(error).to.be.null
		expect(unit).to.be.validUnit

		const { response } = await this.network.getAaResponseToUnitOnNode(this.carol, unit)
		console.log(response.response.error)
		expect(response.response.error).to.be.undefined
		expect(response.bounced).to.be.false
		expect(response.response_unit).to.be.null

		const { vars: coop_vars } = await this.carol.readAAStateVars(this.coop_aa)
		expect(coop_vars['variables']).to.deep.eq(this.variables)

		this.carolVotes = {
			by_votes_share: {
				value,
				sqrt_balance,
			},
		}
		const { vars } = await this.carol.readAAStateVars(this.governance_aa)
		expect(vars['support_' + name + '_' + value]).to.deepCloseTo(sqrt_balance, 14)
		expect(vars['leader_' + name]).to.eq(value)
		expect(vars['challenging_period_start_ts_' + name]).to.eq(response.timestamp)
		expect(vars['choice_' + this.carolAddress + '_' + name]).to.eq(value)
		expect(vars['votes_' + this.carolAddress]).deepCloseTo(this.carolVotes, 14)

	})


	it("Alice commits the new by-votes share", async () => {
		await this.timetravel('4d')
		const name = 'by_votes_share'
		const value = 0.3
		const { unit, error } = await this.alice.triggerAaWithData({
			toAddress: this.governance_aa,
			amount: 10000,
			data: {
				name,
				commit: 1,
			},
		})
		console.log({error, unit})
		expect(error).to.be.null
		expect(unit).to.be.validUnit

		const { response } = await this.network.getAaResponseToUnitOnNode(this.alice, unit)
		console.log(response.response.error)
		expect(response.response.error).to.be.undefined
		expect(response.bounced).to.be.false
		expect(response.response_unit).to.be.validUnit

		const { vars } = await this.alice.readAAStateVars(this.governance_aa)
		expect(vars[name]).to.eq(value)

		this.variables.by_votes_share = value
		const { vars: coop_vars } = await this.alice.readAAStateVars(this.coop_aa)
		expect(coop_vars.variables).to.deep.eq(this.variables)

	})


	it('Governance can commit a leader after its only vote is removed', async () => {
		const name = 'referral_reward'
		const value = 0

		// Carol creates the only support for a new leader.
		const { unit: vote_unit, error: vote_error } = await this.carol.triggerAaWithData({
			toAddress: this.governance_aa,
			amount: 10000,
			data: { name, value },
		})
		expect(vote_error).to.be.null
		expect(vote_unit).to.be.validUnit
		const { response: vote_response } = await this.network.getAaResponseToUnitOnNode(this.carol, vote_unit)
		expect(vote_response.response.error).to.be.undefined
		expect(vote_response.bounced).to.be.false

		// Bob adds a smaller competing vote. Once Carol removes her vote,
		// Bob's value has positive support while the stale leader has zero.
		const competing_value = 1
		const { unit: competing_unit, error: competing_error } = await this.bob.triggerAaWithData({
			toAddress: this.governance_aa,
			amount: 10000,
			data: { name, value: competing_value },
		})
		expect(competing_error).to.be.null
		expect(competing_unit).to.be.validUnit
		const { response: competing_response } = await this.network.getAaResponseToUnitOnNode(this.bob, competing_unit)
		expect(competing_response.response.error).to.be.undefined
		expect(competing_response.bounced).to.be.false

		// Carol removes her vote by omitting value.
		const { unit: remove_unit, error: remove_error } = await this.carol.triggerAaWithData({
			toAddress: this.governance_aa,
			amount: 10000,
			data: { name },
		})
		expect(remove_error).to.be.null
		expect(remove_unit).to.be.validUnit
		const { response: remove_response } = await this.network.getAaResponseToUnitOnNode(this.carol, remove_unit)
		expect(remove_response.response.error).to.be.undefined
		expect(remove_response.bounced).to.be.false

		const { vars: after_remove } = await this.carol.readAAStateVars(this.governance_aa)
		expect(after_remove['support_' + name + '_' + value] || 0).to.eq(0)
		expect(after_remove['support_' + name + '_' + competing_value]).to.be.gt(0)
		expect(after_remove['leader_' + name]).to.eq(value)
		expect(after_remove['votes_' + this.carolAddress][name]).to.be.undefined

		// The stale leader remains committable after the challenge period despite zero support.
		await this.timetravel('4d')
		const { unit: commit_unit, error: commit_error } = await this.alice.triggerAaWithData({
			toAddress: this.governance_aa,
			amount: 10000,
			data: { name, commit: 1 },
		})
		expect(commit_error).to.be.null
		expect(commit_unit).to.be.validUnit
		const { response: commit_response } = await this.network.getAaResponseToUnitOnNode(this.alice, commit_unit)
		expect(commit_response.response.error).to.be.undefined
		expect(commit_response.bounced).to.be.false
		expect(commit_response.response_unit).to.be.validUnit

		const { vars: committed } = await this.alice.readAAStateVars(this.governance_aa)
		expect(committed[name]).to.eq(value)
		const { vars: coop_vars } = await this.alice.readAAStateVars(this.coop_aa)
		expect(coop_vars.variables[name]).to.eq(value)
	})

	it('Alice claims', async () => {
		const timestamp = await this.timetravel('0d')
		this.update_emissions(timestamp)
		this.update_user(this.alice_profile, timestamp)
		expect(this.alice_profile.liquid_balance).to.be.gt(0)
		this.check_totals()

		const restake_percent = 15
		const claimed_amount = Math.floor(this.alice_profile.liquid_balance * (1 - restake_percent/100))
		const restaked_amount = this.alice_profile.liquid_balance * restake_percent/100

		const { unit, error } = await this.alice.triggerAaWithData({
			toAddress: this.coop_aa,
			amount: 10_000,
			data: {
				claim: 1,
				restake_percent,
			},
		})
		console.log({error, unit})
		expect(error).to.be.null
		expect(unit).to.be.validUnit

		const { response } = await this.network.getAaResponseToUnitOnNode(this.alice, unit)
		expect(response.response.error).to.be.undefined
		expect(response.bounced).to.be.false
		expect(response.response_unit).to.be.validUnit
		expect(response.response.responseVars.message).to.be.eq('Claimed')

		const { unitObj } = await this.alice.getUnitInfo({ unit: response.response_unit })
		console.log(Utils.getExternalPayments(unitObj))
		expect(Utils.getExternalPayments(unitObj)).to.deep.equalInAnyOrder([
			{
				asset: this.asset,
				address: this.aliceAddress,
				amount: claimed_amount,
			},
		])
		
		this.alice_liquid = claimed_amount
		this.alice_profile.liquid_balance = 0
		this.alice_profile.balance += restaked_amount
		this.alice_profile.total_balance += restaked_amount
		this.state.total_locked += restaked_amount
		this.state.total_votes_bal += restaked_amount * this.alice_profile.votes

		const { vars } = await this.alice.readAAStateVars(this.coop_aa)
		expect(vars['user_' + this.aliceAddress]).to.deepCloseTo(this.alice_profile, 14)
		expect(vars.state).to.deepCloseTo(this.state, 13)
		this.check_totals()
	})


	it('Alice replaces some Bytes with COOP', async () => {
		const timestamp = await this.timetravel('10d')
		this.update_emissions(timestamp)
		this.update_user(this.alice_profile, timestamp)
		this.check_totals()

		const ceiling_price = 2 ** ((timestamp - this.launch_ts) / 365 / 24 / 3600)
		const amount = 1e6
		const out_bytes_amount = Math.floor(amount * ceiling_price)

		const { unit, error } = await this.alice.sendMulti({
			outputs_by_asset: {
				[this.asset]: [{ address: this.coop_aa, amount: amount }],
				base: [{ address: this.coop_aa, amount: 10_000 }],
			},
			messages: [{
				app: 'data',
				payload: {
					replace: 1,
				}
			}],
			spend_unconfirmed: 'all',
		})
		expect(error).to.be.null
		expect(unit).to.be.validUnit

		const { response } = await this.network.getAaResponseToUnitOnNode(this.alice, unit)
		expect(response.response.error).to.be.undefined
		expect(response.bounced).to.be.false
		expect(response.response_unit).to.be.validUnit

		this.alice_profile.balance += amount
		this.alice_profile.bytes_balance -= out_bytes_amount
		const new_total_balance = this.alice_profile.balance + this.alice_profile.bytes_balance / ceiling_price * this.variables.bytes_reducer
		const delta_total_balance = new_total_balance - this.alice_profile.total_balance
		this.alice_profile.total_balance = new_total_balance
		this.state.total_locked += amount
		this.state.total_locked_bytes -= out_bytes_amount
		this.state.total_votes_bal += delta_total_balance * this.alice_profile.votes

		const { vars } = await this.alice.readAAStateVars(this.coop_aa)
		expect(vars['user_' + this.aliceAddress]).to.deepCloseTo(this.alice_profile, 13)
		expect(vars.state).to.deepCloseTo(this.state, 13)
		this.check_totals()

		const { unitObj } = await this.alice.getUnitInfo({ unit: response.response_unit })
		console.log(Utils.getExternalPayments(unitObj))
		expect(Utils.getExternalPayments(unitObj)).to.deep.equalInAnyOrder([
			{
				address: this.aliceAddress,
				amount: out_bytes_amount,
			},
		])
	})




	it('Carol tries to withdraw before unlock', async () => {
		const { unit, error } = await this.carol.triggerAaWithData({
			toAddress: this.coop_aa,
			amount: 10000,
			data: {
				withdraw: 1,
			},
		})
		expect(error).to.be.null
		expect(unit).to.be.validUnit

		const { response } = await this.network.getAaResponseToUnitOnNode(this.carol, unit)
		expect(response.response.error.message).to.be.eq(`your balance unlocks on ${this.carol_profile.unlock_date}`)
		expect(response.bounced).to.be.true
		expect(response.response_unit).to.be.null
	})


	it('Carol withdraws, then claims emissions from an expired stale vote', async () => {
		const timestamp = await this.timetravel('490d')
		this.update_emissions(timestamp)
		this.update_user(this.carol_profile, timestamp)
		expect(this.carol_profile.liquid_balance).to.be.gt(0)
		this.check_totals()

		const original_unlock_date = this.carol_profile.unlock_date
		const pre_withdraw_claim_amount = Math.floor(this.carol_profile.liquid_balance)
		expect(pre_withdraw_claim_amount).to.be.gt(0)
		const { unit: pre_claim_unit, error: pre_claim_error } = await this.carol.triggerAaWithData({
			toAddress: this.coop_aa,
			amount: 10000,
			data: {
				claim: 1,
				restake_percent: 0,
			},
		})
		expect(pre_claim_error).to.be.null
		expect(pre_claim_unit).to.be.validUnit

		const { response: pre_claim_response } = await this.network.getAaResponseToUnitOnNode(this.carol, pre_claim_unit)
		expect(pre_claim_response.response.error).to.be.undefined
		expect(pre_claim_response.bounced).to.be.false
		expect(pre_claim_response.response_unit).to.be.validUnit
		expect(pre_claim_response.response.responseVars.message).to.eq('Claimed')

		const { unitObj: pre_claim_unit_obj } = await this.carol.getUnitInfo({ unit: pre_claim_response.response_unit })
		expect(Utils.getExternalPayments(pre_claim_unit_obj)).to.deep.equalInAnyOrder([
			{
				asset: this.asset,
				address: this.carolAddress,
				amount: pre_withdraw_claim_amount,
			},
		])
		this.carol_profile.liquid_balance = 0
		const { vars: pre_claim_vars } = await this.carol.readAAStateVars(this.coop_aa)
		expect(pre_claim_vars['user_' + this.carolAddress]).to.deepCloseTo(this.carol_profile, 13)
		expect(pre_claim_vars.state).to.deepCloseTo(this.state, 13)
		this.check_totals()

		// The pre-withdraw claim checkpoints all rewards earned before exit.
		const first_withdraw_amount = Math.min(this.carol_profile.balance, 4e15)
		expect(first_withdraw_amount).to.eq(this.carol_profile.balance)
		const first_withdraw_payment = Math.floor(first_withdraw_amount + this.carol_profile.liquid_balance)
		const { unit: first_withdraw_unit, error: first_withdraw_error } = await this.carol.triggerAaWithData({
			toAddress: this.coop_aa,
			amount: 10000,
			data: {
				withdraw: 1,
			},
		})
		expect(first_withdraw_error).to.be.null
		expect(first_withdraw_unit).to.be.validUnit

		const { response: first_withdraw_response } = await this.network.getAaResponseToUnitOnNode(this.carol, first_withdraw_unit)
		expect(first_withdraw_response.response.error).to.be.undefined
		expect(first_withdraw_response.bounced).to.be.false
		expect(first_withdraw_response.response_unit).to.be.validUnit
		expect(first_withdraw_response.response.responseVars.message).to.eq('Withdrawn')

		const { unitObj: first_withdraw_unit_obj } = await this.carol.getUnitInfo({ unit: first_withdraw_response.response_unit })
		expect(Utils.getExternalPayments(first_withdraw_unit_obj)).to.deep.equalInAnyOrder([
			{
				asset: this.asset,
				address: this.carolAddress,
				amount: first_withdraw_payment,
			},
			{
				address: this.governance_aa,
				amount: 1000,
			},
		])

		const first_new_balance = this.carol_profile.balance - first_withdraw_amount
		this.state.total_locked -= first_withdraw_amount
		this.state.total_locked_bytes -= this.carol_profile.bytes_balance
		this.state.total_votes_bal -= (this.carol_profile.total_balance - first_new_balance) * (this.carol_profile.votes || 0)
		this.carol_profile.balance = first_new_balance
		this.carol_profile.bytes_balance = 0
		this.carol_profile.liquid_balance = 0
		this.carol_profile.total_balance = this.carol_profile.balance

		const { vars: first_withdraw_vars } = await this.carol.readAAStateVars(this.coop_aa)
		expect(first_withdraw_vars['user_' + this.carolAddress]).to.deepCloseTo(this.carol_profile, 13)
		expect(first_withdraw_vars.state).to.deepCloseTo(this.state, 13)
		this.check_totals()
		expect(this.carol_profile.balance).to.eq(0)
		expect(this.carol_profile.votes).to.be.gt(0)

		// Carol's vote is older than the 90-day lifetime but remains in COOP state.
		const carol_self_vote = first_withdraw_vars['vote_' + this.carolAddress + '_' + this.carolAddress]
		expect(carol_self_vote).to.exist
		expect(timestamp - carol_self_vote.ts).to.be.gt(90 * 24 * 3600)
		expect(first_withdraw_vars.state.total_votes).to.deepCloseTo(this.state.total_votes, 14)

		this.carolVotes.by_votes_share.sqrt_balance = 0
		const { vars: governance_vars } = await this.carol.readAAStateVars(this.governance_aa)
		const checkVar = (name, value) => {
			expect(governance_vars['support_' + name + '_' + value]).to.eq(0)
			expect(governance_vars['leader_' + name]).to.eq(value)
			expect(governance_vars['choice_' + this.carolAddress + '_' + name]).to.eq(value)
		}
		checkVar('by_votes_share', 0.3)
		expect(governance_vars['votes_' + this.carolAddress]).deep.eq(this.carolVotes)

		// One day after exit, only the vote-based reward component can accrue:
		// Carol's old total_balance is zero, while her stale votes are still counted.
		const post_withdraw_timestamp = await this.timetravel('30d')
		const locked_emissions_before_period = this.state.locked_emissions
		const liquid_emissions_before_period = this.state.liquid_emissions
		this.update_emissions(post_withdraw_timestamp)
		const period_locked_emissions = this.state.locked_emissions - locked_emissions_before_period
		const period_liquid_emissions = this.state.liquid_emissions - liquid_emissions_before_period
		const stale_votes = this.carol_profile.votes
		const previous_locked_per_vote = this.carol_profile.last_locked_emissions_per_vote
		const previous_liquid_per_vote = this.carol_profile.last_liquid_emissions_per_vote
		const expected_stale_locked = this.variables.by_votes_share * stale_votes * (this.state.locked_emissions_per_vote - previous_locked_per_vote)
		const expected_stale_liquid = this.variables.by_votes_share * stale_votes * (this.state.liquid_emissions_per_vote - previous_liquid_per_vote)
		const vote_pool_locked = this.variables.by_votes_share * period_locked_emissions
		const vote_pool_liquid = this.variables.by_votes_share * period_liquid_emissions
		const stale_vote_fraction = stale_votes / this.state.total_votes
		const active_shortfall_locked = vote_pool_locked * stale_vote_fraction
		const active_shortfall_liquid = vote_pool_liquid * stale_vote_fraction
		console.log('STALE_VOTE_METRICS', JSON.stringify({by_votes_share: this.variables.by_votes_share, stale_votes, total_votes: this.state.total_votes, stale_vote_fraction, period_locked_emissions, period_liquid_emissions, vote_pool_locked, vote_pool_liquid, expected_stale_locked, expected_stale_liquid, active_shortfall_locked, active_shortfall_liquid, previous_locked_per_vote, previous_liquid_per_vote, current_locked_per_vote: this.state.locked_emissions_per_vote, current_liquid_per_vote: this.state.liquid_emissions_per_vote, total_votes_bal: this.state.total_votes_bal, carol_balance_before_update: this.carol_profile.balance, carol_liquid_before_update: this.carol_profile.liquid_balance}));
		expect(active_shortfall_locked).to.be.closeTo(expected_stale_locked, 1e-5)
		expect(active_shortfall_liquid).to.be.closeTo(expected_stale_liquid, 1e-5)
		this.update_user(this.carol_profile, post_withdraw_timestamp)
		console.log('STALE_VOTE_CREDIT', JSON.stringify({balance: this.carol_profile.balance, liquid_balance: this.carol_profile.liquid_balance, total_balance: this.carol_profile.total_balance, votes: this.carol_profile.votes, total_locked: this.state.total_locked, total_votes: this.state.total_votes, total_votes_bal: this.state.total_votes_bal}));
		expect(this.carol_profile.balance).to.be.closeTo(expected_stale_locked, 1e-7)
		expect(this.carol_profile.liquid_balance).to.be.closeTo(expected_stale_liquid, 1e-7)
		expect(this.carol_profile.balance).to.be.gt(0)
		expect(this.carol_profile.liquid_balance).to.be.gt(0)
		expect(this.carol_profile.unlock_date).to.eq(original_unlock_date)
		this.check_totals()

		const post_withdraw_claim_amount = Math.floor(this.carol_profile.liquid_balance)
		expect(post_withdraw_claim_amount).to.be.gt(0)
		const { unit: post_claim_unit, error: post_claim_error } = await this.carol.triggerAaWithData({
			toAddress: this.coop_aa,
			amount: 10000,
			data: {
				claim: 1,
				restake_percent: 0,
			},
		})
		expect(post_claim_error).to.be.null
		expect(post_claim_unit).to.be.validUnit

		const { response: post_claim_response } = await this.network.getAaResponseToUnitOnNode(this.carol, post_claim_unit)
		expect(post_claim_response.response.error).to.be.undefined
		expect(post_claim_response.bounced).to.be.false
		expect(post_claim_response.response_unit).to.be.validUnit
		expect(post_claim_response.response.responseVars.message).to.eq('Claimed')
		const { unitObj: post_claim_unit_obj } = await this.carol.getUnitInfo({ unit: post_claim_response.response_unit })
		expect(Utils.getExternalPayments(post_claim_unit_obj)).to.deep.equalInAnyOrder([
			{
				asset: this.asset,
				address: this.carolAddress,
				amount: post_withdraw_claim_amount,
			},
		])
		this.carol_profile.liquid_balance = 0
		const { vars: post_claim_vars } = await this.carol.readAAStateVars(this.coop_aa)
		expect(post_claim_vars['user_' + this.carolAddress]).to.deepCloseTo(this.carol_profile, 13)
		expect(post_claim_vars.state).to.deepCloseTo(this.state, 13)
		expect(post_claim_vars['user_' + this.carolAddress].balance).to.be.gt(0)
		this.check_totals()

		// The original unlock date has passed; restake_percent=0 did not extend it.
		const second_withdraw_amount = Math.min(this.carol_profile.balance, 4e15)
		expect(second_withdraw_amount).to.be.gt(0)
		expect(second_withdraw_amount).to.eq(this.carol_profile.balance)
		const second_withdraw_payment = Math.floor(second_withdraw_amount + this.carol_profile.liquid_balance)
		const { unit: second_withdraw_unit, error: second_withdraw_error } = await this.carol.triggerAaWithData({
			toAddress: this.coop_aa,
			amount: 10000,
			data: {
				withdraw: 1,
			},
		})
		expect(second_withdraw_error).to.be.null
		expect(second_withdraw_unit).to.be.validUnit
		const { response: second_withdraw_response } = await this.network.getAaResponseToUnitOnNode(this.carol, second_withdraw_unit)
		expect(second_withdraw_response.response.error).to.be.undefined
		expect(second_withdraw_response.bounced).to.be.false
		expect(second_withdraw_response.response_unit).to.be.validUnit
		expect(second_withdraw_response.response.responseVars.message).to.eq('Withdrawn')
		const { unitObj: second_withdraw_unit_obj } = await this.carol.getUnitInfo({ unit: second_withdraw_response.response_unit })
		expect(Utils.getExternalPayments(second_withdraw_unit_obj)).to.deep.equalInAnyOrder([
			{
				asset: this.asset,
				address: this.carolAddress,
				amount: second_withdraw_payment,
			},
			{
				address: this.governance_aa,
				amount: 1000,
			},
		])

		const second_new_balance = this.carol_profile.balance - second_withdraw_amount
		this.state.total_locked -= second_withdraw_amount
		this.state.total_locked_bytes -= this.carol_profile.bytes_balance
		this.state.total_votes_bal -= (this.carol_profile.total_balance - second_new_balance) * (this.carol_profile.votes || 0)
		this.carol_profile.balance = second_new_balance
		this.carol_profile.bytes_balance = 0
		this.carol_profile.liquid_balance = 0
		this.carol_profile.total_balance = this.carol_profile.balance
		const { vars: second_withdraw_vars } = await this.carol.readAAStateVars(this.coop_aa)
		expect(second_withdraw_vars['user_' + this.carolAddress]).to.deepCloseTo(this.carol_profile, 13)
		expect(second_withdraw_vars.state).to.deepCloseTo(this.state, 13)
		expect(this.carol_profile.balance).to.eq(0)
		expect(this.carol_profile.votes).to.eq(stale_votes)
		this.check_totals()
	})


	after(async () => {
		await this.network.stop()
	})
})
