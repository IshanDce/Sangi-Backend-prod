"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.getNotificationHistory = exports.sendNotification = exports.getBankAccounts = exports.rejectWithdrawal = exports.approveWithdrawal = exports.getWithdrawals = exports.deleteService = exports.updateService = exports.createService = exports.getServices = exports.adjustBookingBill = exports.getBookingById = exports.getBookings = exports.toggleBlockUser = exports.updateStaffPoliceVerification = exports.updateStaffKyc = exports.getStaffById = exports.getStaff = exports.getCustomerById = exports.getCustomers = exports.getDashboardStats = exports.getAdminProfile = exports.adminLogin = void 0;
const jsonwebtoken_1 = __importDefault(require("jsonwebtoken"));
const mongoose_1 = __importDefault(require("mongoose"));
const User_1 = require("../../models/User");
const StaffProfile_1 = require("../../models/StaffProfile");
const Booking_1 = require("../../models/Booking");
const Transaction_1 = require("../../models/Transaction");
const Notification_1 = require("../../models/Notification");
const Service_1 = require("../../models/Service");
const WithdrawalRequest_1 = require("../../models/WithdrawalRequest");
const fcm_1 = require("../../utils/fcm");
// ══════════════════════════════════════════════════════════════════════
// 1. ADMIN AUTHENTICATION
// ══════════════════════════════════════════════════════════════════════
// POST /api/v1/admin/auth/login
const adminLogin = async (req, res) => {
    try {
        const { email, password } = req.body;
        if (!email || !password) {
            res.status(400).json({ success: false, message: 'Email and password are required' });
            return;
        }
        const user = await User_1.User.findOne({ email: email.toLowerCase().trim() });
        if (!user) {
            res.status(401).json({ success: false, message: 'Invalid credentials' });
            return;
        }
        if (user.role !== 'admin') {
            res.status(403).json({ success: false, message: 'Access denied. Administrator privileges required.' });
            return;
        }
        const isMatch = await user.comparePassword(password);
        if (!isMatch) {
            res.status(401).json({ success: false, message: 'Invalid credentials' });
            return;
        }
        const token = jsonwebtoken_1.default.sign({ id: user._id.toString(), role: user.role }, process.env.JWT_SECRET, { expiresIn: '7d' });
        res.json({
            success: true,
            token,
            user: {
                id: user._id,
                fullName: user.fullName,
                email: user.email,
                phone: user.phone,
                role: user.role,
            },
        });
    }
    catch (err) {
        res.status(500).json({ success: false, message: err.message || 'Login failed' });
    }
};
exports.adminLogin = adminLogin;
// GET /api/v1/admin/auth/me
const getAdminProfile = async (req, res) => {
    try {
        const user = await User_1.User.findById(req.user.id).select('-passwordHash');
        if (!user) {
            res.status(404).json({ success: false, message: 'Admin user not found' });
            return;
        }
        res.json({ success: true, user });
    }
    catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};
exports.getAdminProfile = getAdminProfile;
// ══════════════════════════════════════════════════════════════════════
// 2. DASHBOARD STATS
// ══════════════════════════════════════════════════════════════════════
// GET /api/v1/admin/dashboard/stats
const getDashboardStats = async (req, res) => {
    try {
        const [totalCustomers, totalStaff, pendingKycCount, pendingPoliceCount, approvedStaffCount, totalBookings, ongoingBookings, completedBookings, pendingWithdrawals, servicesCount,] = await Promise.all([
            User_1.User.countDocuments({ role: 'customer' }),
            User_1.User.countDocuments({ role: 'staff' }),
            StaffProfile_1.StaffProfile.countDocuments({ kycStatus: 'pending' }),
            StaffProfile_1.StaffProfile.countDocuments({ policeVerificationStatus: 'pending' }),
            StaffProfile_1.StaffProfile.countDocuments({ kycStatus: 'approved' }),
            Booking_1.Booking.countDocuments(),
            Booking_1.Booking.countDocuments({ status: { $in: ['accepted', 'ongoing'] } }),
            Booking_1.Booking.countDocuments({ status: { $in: ['completed', 'serviceCompleted', 'paymentCompleted'] } }),
            WithdrawalRequest_1.WithdrawalRequest.countDocuments({ status: 'pending' }),
            Service_1.Service.countDocuments({ isActive: true }),
        ]);
        const incompleteKycCount = Math.max(0, totalStaff - approvedStaffCount - pendingKycCount);
        // Financial totals
        const revenueAgg = await Booking_1.Booking.aggregate([
            { $match: { status: { $in: ['paymentSuccess', 'accepted', 'ongoing', 'serviceCompleted', 'paymentCompleted', 'completed'] } } },
            { $group: { _id: null, totalBookingFee: { $sum: '$bookingFee' }, totalServiceRevenue: { $sum: '$totalServiceAmount' } } },
        ]);
        const totalBookingFees = revenueAgg[0]?.totalBookingFee ?? 0;
        const totalServiceVolume = revenueAgg[0]?.totalServiceRevenue ?? 0;
        // Pending withdrawal amount
        const pendingWithdrawalAmountAgg = await WithdrawalRequest_1.WithdrawalRequest.aggregate([
            { $match: { status: 'pending' } },
            { $group: { _id: null, total: { $sum: '$amount' } } },
        ]);
        const pendingPayoutAmount = pendingWithdrawalAmountAgg[0]?.total ?? 0;
        // Recent 5 bookings
        const recentBookings = await Booking_1.Booking.find()
            .populate('customerId', 'fullName phone email')
            .populate('staffId', 'fullName phone')
            .sort({ createdAt: -1 })
            .limit(5);
        // Recent 5 pending KYC
        const pendingKycList = await StaffProfile_1.StaffProfile.find({ kycStatus: 'pending' })
            .populate('userId', 'fullName phone email profilePhotoUrl createdAt')
            .sort({ updatedAt: -1 })
            .limit(5);
        res.json({
            success: true,
            stats: {
                totalCustomers,
                totalStaff,
                pendingKycCount,
                pendingPoliceCount,
                incompleteKycCount,
                approvedStaffCount,
                totalBookings,
                ongoingBookings,
                completedBookings,
                pendingWithdrawals,
                pendingPayoutAmount,
                totalBookingFees,
                totalServiceVolume,
                servicesCount,
            },
            recentBookings,
            pendingKycList,
        });
    }
    catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};
exports.getDashboardStats = getDashboardStats;
// ══════════════════════════════════════════════════════════════════════
// 3. CUSTOMER MANAGEMENT
// ══════════════════════════════════════════════════════════════════════
// GET /api/v1/admin/customers
const getCustomers = async (req, res) => {
    try {
        const { search, isBlocked, page = 1, limit = 20 } = req.query;
        const query = { role: 'customer' };
        if (search) {
            const q = String(search).trim();
            query.$or = [
                { fullName: { $regex: q, $options: 'i' } },
                { phone: { $regex: q, $options: 'i' } },
                { email: { $regex: q, $options: 'i' } },
                { referralCode: { $regex: q, $options: 'i' } },
            ];
        }
        if (isBlocked !== undefined && isBlocked !== 'all') {
            query.isBlocked = isBlocked === 'true';
        }
        const skip = (Number(page) - 1) * Number(limit);
        const [customers, total] = await Promise.all([
            User_1.User.find(query)
                .select('-passwordHash')
                .sort({ createdAt: -1 })
                .skip(skip)
                .limit(Number(limit)),
            User_1.User.countDocuments(query),
        ]);
        // Attach booking counts
        const customerIds = customers.map((c) => c._id);
        const bookingCounts = await Booking_1.Booking.aggregate([
            { $match: { customerId: { $in: customerIds } } },
            { $group: { _id: '$customerId', count: { $sum: 1 } } },
        ]);
        const countMap = new Map(bookingCounts.map((b) => [b._id.toString(), b.count]));
        const enriched = customers.map((c) => ({
            ...c.toObject(),
            totalBookings: countMap.get(c._id.toString()) || 0,
        }));
        res.json({
            success: true,
            customers: enriched,
            pagination: {
                total,
                page: Number(page),
                pages: Math.ceil(total / Number(limit)),
            },
        });
    }
    catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};
exports.getCustomers = getCustomers;
// GET /api/v1/admin/customers/:id
const getCustomerById = async (req, res) => {
    try {
        const customer = await User_1.User.findOne({ _id: req.params.id, role: 'customer' }).select('-passwordHash');
        if (!customer) {
            res.status(404).json({ success: false, message: 'Customer not found' });
            return;
        }
        const [bookings, transactions] = await Promise.all([
            Booking_1.Booking.find({ customerId: customer._id }).populate('staffId', 'fullName phone').sort({ createdAt: -1 }).limit(20),
            Transaction_1.Transaction.find({ userId: customer._id }).sort({ createdAt: -1 }).limit(20),
        ]);
        res.json({
            success: true,
            customer,
            bookings,
            transactions,
        });
    }
    catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};
exports.getCustomerById = getCustomerById;
// ══════════════════════════════════════════════════════════════════════
// 4. STAFF MANAGEMENT & KYC APPROVAL
// ══════════════════════════════════════════════════════════════════════
// GET /api/v1/admin/staff
const getStaff = async (req, res) => {
    try {
        const { search, kycStatus, policeVerificationStatus, isBlocked, service, page = 1, limit = 20 } = req.query;
        const userQuery = { role: 'staff' };
        if (search) {
            const q = String(search).trim();
            userQuery.$or = [
                { fullName: { $regex: q, $options: 'i' } },
                { phone: { $regex: q, $options: 'i' } },
                { email: { $regex: q, $options: 'i' } },
            ];
        }
        if (isBlocked !== undefined && isBlocked !== 'all') {
            userQuery.isBlocked = isBlocked === 'true';
        }
        const staffUsers = await User_1.User.find(userQuery).select('-passwordHash');
        const userIds = staffUsers.map((u) => u._id);
        const profileQuery = { userId: { $in: userIds } };
        if (kycStatus && kycStatus !== 'all' && kycStatus !== 'not_submitted') {
            profileQuery.kycStatus = kycStatus;
        }
        if (policeVerificationStatus && policeVerificationStatus !== 'all' && policeVerificationStatus !== 'not_submitted') {
            profileQuery.policeVerificationStatus = policeVerificationStatus;
        }
        if (service && service !== 'all') {
            profileQuery.services = service;
        }
        const profiles = await StaffProfile_1.StaffProfile.find(profileQuery);
        const profileMap = new Map(profiles.map((p) => [p.userId.toString(), p]));
        // Match filtered results
        let matched = [];
        const hasKycFilter = Boolean(kycStatus && kycStatus !== 'all');
        const hasPoliceFilter = Boolean(policeVerificationStatus && policeVerificationStatus !== 'all');
        if (hasKycFilter || hasPoliceFilter) {
            matched = staffUsers
                .filter((u) => {
                const prof = profileMap.get(u._id.toString());
                if (hasKycFilter) {
                    if (kycStatus === 'not_submitted') {
                        if (prof && prof.kycStatus !== 'not_submitted')
                            return false;
                    }
                    else if (!prof) {
                        return false;
                    }
                }
                if (hasPoliceFilter) {
                    if (policeVerificationStatus === 'not_submitted') {
                        if (prof && prof.policeVerificationStatus && prof.policeVerificationStatus !== 'not_submitted')
                            return false;
                    }
                    else if (!prof) {
                        return false;
                    }
                }
                return true;
            })
                .map((u) => ({
                ...u.toObject(),
                profile: profileMap.get(u._id.toString()) || null,
            }));
        }
        else {
            matched = staffUsers.map((u) => ({
                ...u.toObject(),
                profile: profileMap.get(u._id.toString()) || null,
            }));
        }
        const total = matched.length;
        const skip = (Number(page) - 1) * Number(limit);
        const paginated = matched.slice(skip, skip + Number(limit));
        res.json({
            success: true,
            staff: paginated,
            pagination: {
                total,
                page: Number(page),
                pages: Math.ceil(total / Number(limit)),
            },
        });
    }
    catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};
exports.getStaff = getStaff;
// GET /api/v1/admin/staff/:id
const getStaffById = async (req, res) => {
    try {
        const user = await User_1.User.findOne({ _id: req.params.id, role: 'staff' }).select('-passwordHash');
        if (!user) {
            res.status(404).json({ success: false, message: 'Staff member not found' });
            return;
        }
        const profile = await StaffProfile_1.StaffProfile.findOne({ userId: user._id });
        const [bookings, transactions] = await Promise.all([
            Booking_1.Booking.find({ staffId: user._id }).populate('customerId', 'fullName phone').sort({ createdAt: -1 }).limit(20),
            Transaction_1.Transaction.find({ userId: user._id }).sort({ createdAt: -1 }).limit(20),
        ]);
        res.json({
            success: true,
            user,
            profile,
            bookings,
            transactions,
        });
    }
    catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};
exports.getStaffById = getStaffById;
// PUT /api/v1/admin/staff/:id/kyc (Approve or Reject KYC)
const updateStaffKyc = async (req, res) => {
    try {
        const { action, rejectionReason } = req.body;
        if (!['approve', 'reject'].includes(action)) {
            res.status(400).json({ success: false, message: "Action must be 'approve' or 'reject'" });
            return;
        }
        const user = await User_1.User.findById(req.params.id);
        if (!user) {
            res.status(404).json({ success: false, message: 'User not found' });
            return;
        }
        const profile = await StaffProfile_1.StaffProfile.findOne({ userId: user._id });
        if (!profile) {
            res.status(404).json({ success: false, message: 'Staff profile not found' });
            return;
        }
        if (action === 'approve') {
            profile.kycStatus = 'approved';
            profile.isKycVerified = true;
            if (profile.kyc)
                profile.kyc.rejectionReason = undefined;
            await profile.save();
            // Push notification & in-app record
            await Notification_1.Notification.create({
                userId: user._id,
                title: 'KYC Approved 🎉',
                message: 'Congratulations! Your KYC documents have been verified by SANGI Admin. You are now live and visible to customers.',
                type: 'kyc_approved',
            });
            if (user.fcmToken) {
                await (0, fcm_1.sendPushNotification)({
                    userId: user._id.toString(),
                    fcmToken: user.fcmToken,
                    title: 'KYC Approved 🎉',
                    body: 'Your profile is now verified and active for customer bookings!',
                    type: 'kyc_approved',
                });
            }
            res.json({
                success: true,
                message: `${user.fullName}'s KYC has been successfully APPROVED.`,
                profile,
            });
        }
        else {
            // Reject
            profile.kycStatus = 'rejected';
            profile.isKycVerified = false;
            if (!profile.kyc)
                profile.kyc = {};
            profile.kyc.rejectionReason = rejectionReason || 'Documents unclear or incomplete';
            await profile.save();
            await Notification_1.Notification.create({
                userId: user._id,
                title: 'KYC Action Required ⚠️',
                message: `Your KYC submission was rejected: ${profile.kyc.rejectionReason}. Please re-upload verified documents in profile settings.`,
                type: 'kyc_rejected',
            });
            if (user.fcmToken) {
                await (0, fcm_1.sendPushNotification)({
                    userId: user._id.toString(),
                    fcmToken: user.fcmToken,
                    title: 'KYC Action Required ⚠️',
                    body: `KYC rejected: ${profile.kyc.rejectionReason}. Please check your app to re-upload.`,
                    type: 'kyc_rejected',
                });
            }
            res.json({
                success: true,
                message: `${user.fullName}'s KYC has been rejected.`,
                profile,
            });
        }
    }
    catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};
exports.updateStaffKyc = updateStaffKyc;
// PUT /api/v1/admin/staff/:id/police-verification (Approve or Reject Police Verification for Massage & Spa)
const updateStaffPoliceVerification = async (req, res) => {
    try {
        const { action, rejectionReason } = req.body;
        if (!['approve', 'reject'].includes(action)) {
            res.status(400).json({ success: false, message: "Action must be 'approve' or 'reject'" });
            return;
        }
        const user = await User_1.User.findById(req.params.id);
        if (!user) {
            res.status(404).json({ success: false, message: 'User not found' });
            return;
        }
        const profile = await StaffProfile_1.StaffProfile.findOne({ userId: user._id });
        if (!profile) {
            res.status(404).json({ success: false, message: 'Staff profile not found' });
            return;
        }
        if (action === 'approve') {
            if (!profile.policeVerification?.documentUrl) {
                res.status(400).json({ success: false, message: 'Staff has not uploaded a Police Verification document yet' });
                return;
            }
            profile.policeVerificationStatus = 'approved';
            profile.isPoliceVerified = true;
            profile.policeVerification.rejectionReason = undefined;
            profile.policeVerification.reviewedAt = new Date();
            await profile.save();
            await (0, fcm_1.sendPushNotification)({
                userId: user._id.toString(),
                fcmToken: user.fcmToken,
                title: 'Police Verification Approved 🛡️',
                body: 'Congratulations! Your Police Verification is approved. You are now visible to customers for Massage & Spa bookings.',
                type: 'police_verification_approved',
            });
            res.json({
                success: true,
                message: `${user.fullName}'s Police Verification has been APPROVED.`,
                profile,
            });
        }
        else {
            profile.policeVerificationStatus = 'rejected';
            profile.isPoliceVerified = false;
            if (!profile.policeVerification)
                profile.policeVerification = {};
            profile.policeVerification.rejectionReason = rejectionReason || 'Police Verification document is unclear or invalid';
            profile.policeVerification.reviewedAt = new Date();
            await profile.save();
            await (0, fcm_1.sendPushNotification)({
                userId: user._id.toString(),
                fcmToken: user.fcmToken,
                title: 'Police Verification Rejected ⚠️',
                body: `Police Verification rejected: ${profile.policeVerification.rejectionReason}. Please re-upload in My Services.`,
                type: 'police_verification_rejected',
            });
            res.json({
                success: true,
                message: `${user.fullName}'s Police Verification has been rejected.`,
                profile,
            });
        }
    }
    catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};
exports.updateStaffPoliceVerification = updateStaffPoliceVerification;
// ══════════════════════════════════════════════════════════════════════
// 5. BLOCK / UNBLOCK USERS (CUSTOMER OR STAFF)
// ══════════════════════════════════════════════════════════════════════
// PUT /api/v1/admin/users/:id/block
const toggleBlockUser = async (req, res) => {
    try {
        const { isBlocked, reason } = req.body;
        if (typeof isBlocked !== 'boolean') {
            res.status(400).json({ success: false, message: "'isBlocked' boolean is required" });
            return;
        }
        const user = await User_1.User.findById(req.params.id);
        if (!user) {
            res.status(404).json({ success: false, message: 'User not found' });
            return;
        }
        if (user.role === 'admin') {
            res.status(400).json({ success: false, message: 'Cannot block administrator accounts' });
            return;
        }
        user.isBlocked = isBlocked;
        user.blockReason = isBlocked ? (reason || 'Violation of platform terms') : undefined;
        user.blockedAt = isBlocked ? new Date() : undefined;
        await user.save();
        if (isBlocked) {
            await Notification_1.Notification.create({
                userId: user._id,
                title: 'Account Suspended',
                message: `Your SANGI account has been blocked: ${user.blockReason}`,
                type: 'account_blocked',
            });
            if (user.fcmToken) {
                await (0, fcm_1.sendPushNotification)({
                    userId: user._id.toString(),
                    fcmToken: user.fcmToken,
                    title: 'Account Suspended',
                    body: `Account blocked: ${user.blockReason}`,
                    type: 'account_blocked',
                });
            }
        }
        res.json({
            success: true,
            message: `User ${user.fullName} has been ${isBlocked ? 'BLOCKED' : 'UNBLOCKED'} successfully.`,
            user: {
                id: user._id,
                fullName: user.fullName,
                isBlocked: user.isBlocked,
                blockReason: user.blockReason,
            },
        });
    }
    catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};
exports.toggleBlockUser = toggleBlockUser;
// ══════════════════════════════════════════════════════════════════════
// 6. BOOKINGS MANAGEMENT & LIVE GPS TRACKING
// ══════════════════════════════════════════════════════════════════════
// GET /api/v1/admin/bookings
const getBookings = async (req, res) => {
    try {
        const { status, search, service, page = 1, limit = 20 } = req.query;
        const query = {};
        if (status && status !== 'all') {
            if (status === 'ongoing') {
                query.status = { $in: ['accepted', 'ongoing'] };
            }
            else if (status === 'upcoming') {
                query.status = { $in: ['requested', 'paymentSuccess'] };
            }
            else if (status === 'completed') {
                query.status = { $in: ['completed', 'serviceCompleted', 'paymentCompleted'] };
            }
            else if (status === 'cancelled') {
                query.status = { $in: ['cancelled', 'declined'] };
            }
            else {
                query.status = status;
            }
        }
        if (service && service !== 'all') {
            query.service = { $regex: String(service).trim(), $options: 'i' };
        }
        if (search) {
            const q = String(search).trim();
            query.$or = [
                { bookingNumber: { $regex: q, $options: 'i' } },
                { location: { $regex: q, $options: 'i' } },
            ];
        }
        const skip = (Number(page) - 1) * Number(limit);
        const [bookings, total] = await Promise.all([
            Booking_1.Booking.find(query)
                .populate('customerId', 'fullName phone email lastKnownLat lastKnownLng')
                .populate('staffId', 'fullName phone email')
                .sort({ createdAt: -1 })
                .skip(skip)
                .limit(Number(limit)),
            Booking_1.Booking.countDocuments(query),
        ]);
        // Attach staff live coordinates
        const staffIds = bookings.map((b) => b.staffId?._id).filter(Boolean);
        const staffProfiles = await StaffProfile_1.StaffProfile.find({ userId: { $in: staffIds } }).select('userId location lastLocationUpdateAt');
        const profileMap = new Map(staffProfiles.map((p) => [p.userId.toString(), p]));
        const enriched = bookings.map((b) => {
            const staffUser = b.staffId;
            const staffProf = staffUser ? profileMap.get(staffUser._id?.toString()) : null;
            return {
                ...b.toObject(),
                staffLiveLocation: staffProf?.location?.coordinates
                    ? {
                        lng: staffProf.location.coordinates[0],
                        lat: staffProf.location.coordinates[1],
                        lastUpdateAt: staffProf.lastLocationUpdateAt,
                    }
                    : null,
            };
        });
        res.json({
            success: true,
            bookings: enriched,
            pagination: {
                total,
                page: Number(page),
                pages: Math.ceil(total / Number(limit)),
            },
        });
    }
    catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};
exports.getBookings = getBookings;
// GET /api/v1/admin/bookings/:id
const getBookingById = async (req, res) => {
    try {
        const booking = await Booking_1.Booking.findById(req.params.id)
            .populate('customerId', 'fullName phone email lastKnownLat lastKnownLng')
            .populate('staffId', 'fullName phone email');
        if (!booking) {
            res.status(404).json({ success: false, message: 'Booking not found' });
            return;
        }
        // Attach live staff GPS
        let staffLocation = null;
        if (booking.staffId) {
            const prof = await StaffProfile_1.StaffProfile.findOne({ userId: booking.staffId._id }).select('location lastLocationUpdateAt services experience rating');
            staffLocation = prof;
        }
        res.json({
            success: true,
            booking,
            staffDetails: staffLocation,
        });
    }
    catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};
exports.getBookingById = getBookingById;
// PUT /api/v1/admin/bookings/:id/adjust (Edit / Remove Service Charges & Update Booking)
const adjustBookingBill = async (req, res) => {
    try {
        const { serviceCharge, additionalCharge, status, reason } = req.body;
        if (!reason || !String(reason).trim()) {
            res.status(400).json({ success: false, message: 'Adjustment reason is required' });
            return;
        }
        const booking = await Booking_1.Booking.findById(req.params.id)
            .populate('customerId', 'fullName phone email fcmToken')
            .populate('staffId', 'fullName phone email fcmToken');
        if (!booking) {
            res.status(404).json({ success: false, message: 'Booking not found' });
            return;
        }
        const oldTotal = Number(booking.totalServiceAmount || 0);
        const oldStatus = booking.status;
        // Calculate new charges
        const newServiceCharge = serviceCharge !== undefined ? Math.max(0, Number(serviceCharge)) : (booking.serviceCharge || 0);
        const newAdditionalCharge = additionalCharge !== undefined ? Math.max(0, Number(additionalCharge)) : (booking.additionalCharge || 0);
        const newTotal = newServiceCharge + newAdditionalCharge;
        booking.serviceCharge = newServiceCharge;
        booking.additionalCharge = newAdditionalCharge;
        booking.totalServiceAmount = newTotal;
        const validStatuses = ['pendingPayment', 'paymentSuccess', 'requested', 'accepted', 'declined', 'cancelled', 'ongoing', 'serviceCompleted', 'paymentPending', 'paymentCompleted', 'completed'];
        if (status && validStatuses.includes(status)) {
            booking.status = status;
        }
        const logEntry = `\n[${new Date().toISOString()}] Admin Bill Adjustment: Total ₹${oldTotal} -> ₹${newTotal} (Status: ${oldStatus} -> ${booking.status}). Reason: ${reason.trim()}`;
        booking.notes = (booking.notes || '') + logEntry;
        await booking.save();
        // Notify Customer
        const customer = booking.customerId;
        if (customer?._id) {
            const custMsg = newTotal === 0
                ? `The service charge of ₹${oldTotal} for booking #${booking.bookingNumber} was removed by Admin. You do not need to pay this amount. Reason: ${reason.trim()}`
                : `The service bill for booking #${booking.bookingNumber} was revised from ₹${oldTotal} to ₹${newTotal} by Admin. Reason: ${reason.trim()}`;
            await (0, fcm_1.sendPushNotification)({
                userId: customer._id.toString(),
                fcmToken: customer.fcmToken,
                title: 'Booking Bill Adjusted by Admin',
                body: custMsg,
                type: 'booking_bill_adjusted',
                metadata: {
                    bookingId: booking._id.toString(),
                    bookingNumber: booking.bookingNumber,
                    oldTotal,
                    newTotal,
                    status: booking.status,
                    reason: reason.trim(),
                },
            });
        }
        // Notify Staff
        const staff = booking.staffId;
        if (staff?._id) {
            const staffMsg = newTotal === 0
                ? `The service bill of ₹${oldTotal} submitted for booking #${booking.bookingNumber} was removed by Admin. Reason: ${reason.trim()}`
                : `The service bill for booking #${booking.bookingNumber} was revised from ₹${oldTotal} to ₹${newTotal} by Admin. Reason: ${reason.trim()}`;
            await (0, fcm_1.sendPushNotification)({
                userId: staff._id.toString(),
                fcmToken: staff.fcmToken,
                title: 'Booking Bill Adjusted by Admin',
                body: staffMsg,
                type: 'booking_bill_adjusted',
                metadata: {
                    bookingId: booking._id.toString(),
                    bookingNumber: booking.bookingNumber,
                    oldTotal,
                    newTotal,
                    status: booking.status,
                    reason: reason.trim(),
                },
            });
        }
        res.json({
            success: true,
            message: `Booking #${booking.bookingNumber} bill adjusted to ₹${newTotal}. Notifications sent to customer and staff.`,
            booking,
        });
    }
    catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};
exports.adjustBookingBill = adjustBookingBill;
// ══════════════════════════════════════════════════════════════════════
// 7. SERVICES & BOOKING PRICING MANAGEMENT
// ══════════════════════════════════════════════════════════════════════
// GET /api/v1/admin/services & GET /api/v1/services (Public)
const getServices = async (req, res) => {
    try {
        const isAdmin = Boolean(req.originalUrl?.includes('/admin') ||
            req.baseUrl?.includes('/admin') ||
            req.path?.includes('/admin') ||
            req.query.all === 'true');
        // If admin requests, return all services (both active & inactive).
        // If mobile app requests (/api/v1/services), return only active services!
        const query = isAdmin ? {} : { isActive: true };
        const services = await Service_1.Service.find(query).sort({ sortOrder: 1, createdAt: 1 });
        res.json({ success: true, count: services.length, services });
    }
    catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};
exports.getServices = getServices;
// POST /api/v1/admin/services
const createService = async (req, res) => {
    try {
        const { slug, name, category, imageUrl, bookingFee = 30, basePrice = 299, description = '', sortOrder = 0 } = req.body;
        if (!slug || !name || !category || !imageUrl) {
            res.status(400).json({ success: false, message: 'slug, name, category, and imageUrl are required' });
            return;
        }
        const existing = await Service_1.Service.findOne({ slug: slug.toLowerCase().trim() });
        if (existing) {
            res.status(400).json({ success: false, message: 'A service with this slug already exists' });
            return;
        }
        const service = await Service_1.Service.create({
            slug: slug.toLowerCase().trim(),
            name: name.trim(),
            category: category.trim(),
            imageUrl: imageUrl.trim(),
            bookingFee: Number(bookingFee),
            basePrice: Number(basePrice),
            description: description.trim(),
            sortOrder: Number(sortOrder),
            isActive: true,
        });
        res.json({ success: true, message: 'Service created successfully', service });
    }
    catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};
exports.createService = createService;
// PUT /api/v1/admin/services/:id
const updateService = async (req, res) => {
    try {
        const { name, category, imageUrl, bookingFee, basePrice, description, isActive, sortOrder } = req.body;
        const service = await Service_1.Service.findById(req.params.id);
        if (!service) {
            res.status(404).json({ success: false, message: 'Service not found' });
            return;
        }
        if (name)
            service.name = name.trim();
        if (category)
            service.category = category.trim();
        if (imageUrl)
            service.imageUrl = imageUrl.trim();
        if (bookingFee !== undefined)
            service.bookingFee = Number(bookingFee);
        if (basePrice !== undefined)
            service.basePrice = Number(basePrice);
        if (description !== undefined)
            service.description = description.trim();
        if (isActive !== undefined)
            service.isActive = Boolean(isActive);
        if (sortOrder !== undefined)
            service.sortOrder = Number(sortOrder);
        await service.save();
        res.json({ success: true, message: 'Service updated successfully', service });
    }
    catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};
exports.updateService = updateService;
// DELETE /api/v1/admin/services/:id
const deleteService = async (req, res) => {
    try {
        const service = await Service_1.Service.findByIdAndDelete(req.params.id);
        if (!service) {
            res.status(404).json({ success: false, message: 'Service not found' });
            return;
        }
        res.json({ success: true, message: 'Service deleted successfully' });
    }
    catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};
exports.deleteService = deleteService;
// ══════════════════════════════════════════════════════════════════════
// 8. WITHDRAWAL REQUESTS & PAYOUT APPROVALS (MIN ₹100)
// ══════════════════════════════════════════════════════════════════════
// GET /api/v1/admin/withdrawals
const getWithdrawals = async (req, res) => {
    try {
        const { status, page = 1, limit = 20 } = req.query;
        const query = {};
        if (status && status !== 'all') {
            query.status = status;
        }
        const skip = (Number(page) - 1) * Number(limit);
        const [withdrawals, total] = await Promise.all([
            WithdrawalRequest_1.WithdrawalRequest.find(query)
                .populate('userId', 'fullName phone email role walletBalance bankAccount')
                .sort({ createdAt: -1 })
                .skip(skip)
                .limit(Number(limit)),
            WithdrawalRequest_1.WithdrawalRequest.countDocuments(query),
        ]);
        const userIds = withdrawals.map((w) => w.userId?._id || w.userId).filter(Boolean);
        const staffProfiles = await StaffProfile_1.StaffProfile.find({ userId: { $in: userIds } });
        const staffMap = new Map();
        for (const sp of staffProfiles) {
            staffMap.set(sp.userId.toString(), sp);
        }
        const mapped = withdrawals.map((w) => {
            const u = w.userId;
            const uidStr = u?._id?.toString() || u?.toString();
            const sp = uidStr ? staffMap.get(uidStr) : null;
            let acc = w.accountDetails ? { ...w.accountDetails } : {};
            if (!acc.accountNumber && !acc.upiId) {
                if (sp?.bankAccount && (sp.bankAccount.accountNumber || sp.bankAccount.upiId)) {
                    acc = {
                        bankName: sp.bankAccount.bankName || 'Bank',
                        accountHolderName: sp.bankAccount.accountHolderName || u?.fullName || '',
                        accountNumber: sp.bankAccount.accountNumber || '',
                        ifscCode: sp.bankAccount.ifscCode || '',
                        upiId: sp.bankAccount.upiId || '',
                    };
                }
                else if (u?.bankAccount && (u.bankAccount.accountNumber || u.bankAccount.upiId)) {
                    acc = {
                        bankName: u.bankAccount.bankName || 'Bank',
                        accountHolderName: u.bankAccount.accountHolderName || u.fullName || '',
                        accountNumber: u.bankAccount.accountNumber || '',
                        ifscCode: u.bankAccount.ifscCode || '',
                        upiId: u.bankAccount.upiId || '',
                    };
                }
            }
            const userObj = u && typeof u === 'object' ? {
                _id: u._id,
                fullName: u.fullName || 'User',
                phone: u.phone || '',
                email: u.email || '',
                role: u.role || w.userRole,
                walletBalance: u.walletBalance ?? 0,
            } : null;
            return {
                ...w.toObject(),
                user: userObj,
                userId: userObj || w.userId,
                accountDetails: {
                    bankName: acc.bankName || 'Bank',
                    accountHolderName: acc.accountHolderName || u?.fullName || 'User',
                    accountNumber: acc.accountNumber || '',
                    ifscCode: acc.ifscCode || '',
                    upiId: acc.upiId || '',
                },
            };
        });
        res.json({
            success: true,
            withdrawals: mapped,
            pagination: {
                total,
                page: Number(page),
                pages: Math.ceil(total / Number(limit)),
            },
        });
    }
    catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};
exports.getWithdrawals = getWithdrawals;
// PUT /api/v1/admin/withdrawals/:id/approve
const approveWithdrawal = async (req, res) => {
    try {
        const { utrReference, adminNotes } = req.body;
        if (!utrReference) {
            res.status(400).json({ success: false, message: 'Bank UTR / Transaction Reference is required' });
            return;
        }
        // Atomically claim and approve only if status is strictly 'pending'
        const request = await WithdrawalRequest_1.WithdrawalRequest.findOneAndUpdate({ _id: req.params.id, status: 'pending' }, {
            status: 'approved',
            utrReference: String(utrReference).trim(),
            adminNotes: adminNotes ? String(adminNotes).trim() : undefined,
            processedAt: new Date(),
            processedBy: new mongoose_1.default.Types.ObjectId(req.user.id),
        }, { new: true });
        if (!request) {
            res.status(400).json({ success: false, message: 'Withdrawal request not found or has already been processed' });
            return;
        }
        // Mark corresponding transaction completed (match by amount and pending status)
        await Transaction_1.Transaction.findOneAndUpdate({ userId: request.userId, type: 'withdrawal', status: 'pending', amount: request.amount }, { status: 'completed', subtitle: `Transferred to bank. UTR: ${utrReference} (${request.withdrawalNumber})` });
        // Send push notification & notification document
        const user = await User_1.User.findById(request.userId);
        if (user) {
            await Notification_1.Notification.create({
                userId: user._id,
                title: 'Withdrawal Transferred 🏦',
                message: `₹${request.amount} has been credited to your account via IMPS/UPI. UTR: ${utrReference}`,
                type: 'withdrawal_approved',
            });
            if (user.fcmToken) {
                await (0, fcm_1.sendPushNotification)({
                    userId: user._id.toString(),
                    fcmToken: user.fcmToken,
                    title: 'Withdrawal Transferred 🏦',
                    body: `₹${request.amount} credited! Ref UTR: ${utrReference}`,
                    type: 'withdrawal_approved',
                });
            }
        }
        res.json({
            success: true,
            message: `Withdrawal request ${request.withdrawalNumber} of ₹${request.amount} APPROVED.`,
            withdrawal: request,
        });
    }
    catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};
exports.approveWithdrawal = approveWithdrawal;
// PUT /api/v1/admin/withdrawals/:id/reject
const rejectWithdrawal = async (req, res) => {
    try {
        const { rejectionReason } = req.body;
        if (!rejectionReason) {
            res.status(400).json({ success: false, message: 'Rejection reason is required' });
            return;
        }
        // Atomically claim and reject ONLY if status is strictly 'pending' to prevent double refunds
        const request = await WithdrawalRequest_1.WithdrawalRequest.findOneAndUpdate({ _id: req.params.id, status: 'pending' }, {
            status: 'rejected',
            rejectionReason: String(rejectionReason).trim(),
            processedAt: new Date(),
            processedBy: new mongoose_1.default.Types.ObjectId(req.user.id),
        }, { new: true });
        if (!request) {
            res.status(400).json({ success: false, message: 'Withdrawal request not found or has already been processed' });
            return;
        }
        // REFUND amount back to user's wallet (guaranteed exactly once)
        const updatedUser = await User_1.User.findByIdAndUpdate(request.userId, { $inc: { walletBalance: request.amount } }, { new: true });
        // Record refund transaction
        await Transaction_1.Transaction.create({
            userId: request.userId,
            title: 'Withdrawal Refund',
            subtitle: `Refunded ₹${request.amount}: ${rejectionReason}`,
            amount: request.amount,
            isCredit: true,
            type: 'refund',
            status: 'completed',
        });
        if (updatedUser) {
            await Notification_1.Notification.create({
                userId: updatedUser._id,
                title: 'Withdrawal Declined ⚠️',
                message: `Your withdrawal of ₹${request.amount} was declined: ${rejectionReason}. The amount has been refunded to your wallet.`,
                type: 'withdrawal_rejected',
            });
            if (updatedUser.fcmToken) {
                await (0, fcm_1.sendPushNotification)({
                    userId: updatedUser._id.toString(),
                    fcmToken: updatedUser.fcmToken,
                    title: 'Withdrawal Declined ⚠️',
                    body: `Withdrawal declined: ${rejectionReason}. ₹${request.amount} refunded to wallet.`,
                    type: 'withdrawal_rejected',
                });
            }
        }
        res.json({
            success: true,
            message: `Withdrawal request ${request.withdrawalNumber} REJECTED and ₹${request.amount} refunded to wallet.`,
            withdrawal: request,
        });
    }
    catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};
exports.rejectWithdrawal = rejectWithdrawal;
// ══════════════════════════════════════════════════════════════════════
// 9. BANK DETAILS DIRECTORY
// ══════════════════════════════════════════════════════════════════════
// GET /api/v1/admin/bank-accounts
const getBankAccounts = async (req, res) => {
    try {
        const [staffProfiles, allUsers] = await Promise.all([
            StaffProfile_1.StaffProfile.find({
                $or: [
                    { 'bankAccount.accountNumber': { $exists: true, $ne: '' } },
                    { 'bankAccount.ifscCode': { $exists: true, $ne: '' } },
                    { 'bankAccount.upiId': { $exists: true, $ne: '' } },
                ],
            }).populate('userId', 'fullName phone email role walletBalance isBlocked bankAccount'),
            User_1.User.find({
                $or: [
                    { 'bankAccount.accountNumber': { $exists: true, $ne: '' } },
                    { 'bankAccount.upiId': { $exists: true, $ne: '' } },
                ],
            }).select('fullName phone email role walletBalance isBlocked bankAccount updatedAt'),
        ]);
        const accounts = [];
        const seenUserIds = new Set();
        // 1. Process Staff profiles (merging StaffProfile.bankAccount + User.bankAccount)
        for (const sp of staffProfiles) {
            const u = sp.userId;
            if (!u)
                continue;
            const uidStr = u._id.toString();
            seenUserIds.add(uidStr);
            const bankName = sp.bankAccount?.bankName || u.bankAccount?.bankName || 'Bank';
            const accountHolderName = sp.bankAccount?.accountHolderName || u.bankAccount?.accountHolderName || u.fullName || 'User';
            const accountNumber = sp.bankAccount?.accountNumber || u.bankAccount?.accountNumber || '';
            const ifscCode = sp.bankAccount?.ifscCode || u.bankAccount?.ifscCode || '';
            const upiId = sp.bankAccount?.upiId || u.bankAccount?.upiId || '';
            const hasBank = Boolean(accountNumber && accountNumber.trim() !== '');
            const hasUpi = Boolean(upiId && upiId.trim() !== '');
            const bankAccObj = {
                bankName,
                accountHolderName,
                accountNumber,
                ifscCode,
                upiId,
            };
            accounts.push({
                _id: sp._id,
                id: sp._id,
                userId: u._id,
                fullName: u.fullName || 'Staff Member',
                phone: u.phone || '',
                email: u.email || '',
                role: 'staff',
                walletBalance: u.walletBalance ?? 0,
                isBlocked: Boolean(u.isBlocked),
                bankName,
                accountHolderName,
                accountNumber,
                ifscCode,
                upiId,
                hasBank,
                hasUpi,
                isFullyLinked: hasBank && hasUpi,
                bankAccount: bankAccObj,
                updatedAt: sp.updatedAt || u.updatedAt || new Date(),
            });
        }
        // 2. Process All Users (Customers or any Staff whose bankAccount was saved on User)
        for (const u of allUsers) {
            const uidStr = u._id.toString();
            if (seenUserIds.has(uidStr))
                continue;
            seenUserIds.add(uidStr);
            const b = u.bankAccount || {};
            const bankName = b.bankName || 'Bank';
            const accountHolderName = b.accountHolderName || u.fullName || 'User';
            const accountNumber = b.accountNumber || '';
            const ifscCode = b.ifscCode || '';
            const upiId = b.upiId || '';
            const hasBank = Boolean(accountNumber && accountNumber.trim() !== '');
            const hasUpi = Boolean(upiId && upiId.trim() !== '');
            const bankAccObj = {
                bankName,
                accountHolderName,
                accountNumber,
                ifscCode,
                upiId,
            };
            accounts.push({
                _id: u._id,
                id: u._id,
                userId: u._id,
                fullName: u.fullName || 'User',
                phone: u.phone || '',
                email: u.email || '',
                role: u.role || 'customer',
                walletBalance: u.walletBalance ?? 0,
                isBlocked: Boolean(u.isBlocked),
                bankName,
                accountHolderName,
                accountNumber,
                ifscCode,
                upiId,
                hasBank,
                hasUpi,
                isFullyLinked: hasBank && hasUpi,
                bankAccount: bankAccObj,
                updatedAt: u.updatedAt || new Date(),
            });
        }
        // Sort by latest updated first so newly added/updated bank & UPI accounts appear at top
        accounts.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
        res.json({
            success: true,
            total: accounts.length,
            accounts,
        });
    }
    catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};
exports.getBankAccounts = getBankAccounts;
// ----------------------------------------------------
// 10. NOTIFICATION CENTER (PUSH & IN-APP)
// ----------------------------------------------------
// POST /api/v1/admin/notifications/send
const sendNotification = async (req, res) => {
    try {
        const { target, userId, title, message, type = 'admin_broadcast' } = req.body;
        if (!title || !message) {
            res.status(400).json({ success: false, message: 'Title and message are required' });
            return;
        }
        if (!target) {
            res.status(400).json({
                success: false,
                message: "Target must be 'all_customers', 'all_staff', 'all', 'all_users', 'single', or 'single_user'",
            });
            return;
        }
        let targetUsers = [];
        if (target === 'single' || target === 'single_user') {
            if (!userId) {
                res.status(400).json({ success: false, message: "userId or phone is required when target is single user" });
                return;
            }
            let u = null;
            if (mongoose_1.default.Types.ObjectId.isValid(userId)) {
                u = await User_1.User.findById(userId);
            }
            if (!u) {
                u = await User_1.User.findOne({ phone: userId });
            }
            if (!u) {
                const cleanPhone = userId.replace(/^\+91/, '').trim();
                u = await User_1.User.findOne({ $or: [{ phone: cleanPhone }, { phone: `+91${cleanPhone}` }] });
            }
            if (!u) {
                res.status(404).json({ success: false, message: `User not found with ID/Phone: ${userId}` });
                return;
            }
            targetUsers = [u];
        }
        else if (target === 'all_customers') {
            targetUsers = await User_1.User.find({ role: 'customer', isBlocked: { $ne: true } });
        }
        else if (target === 'all_staff') {
            targetUsers = await User_1.User.find({ role: 'staff', isBlocked: { $ne: true } });
        }
        else if (target === 'all' || target === 'all_users') {
            targetUsers = await User_1.User.find({ role: { $in: ['customer', 'staff'] }, isBlocked: { $ne: true } });
        }
        if (targetUsers.length === 0) {
            res.status(400).json({ success: false, message: 'No eligible recipients found' });
            return;
        }
        // Dispatch FCM push & in-app notification records cleanly
        let pushedCount = 0;
        const sendPromises = targetUsers.map(async (u) => {
            try {
                await (0, fcm_1.sendPushNotification)({
                    userId: u._id.toString(),
                    fcmToken: u.fcmToken || null,
                    title: title.trim(),
                    body: message.trim(),
                    type: type || 'admin_announcement',
                    metadata: { target },
                });
                if (u.fcmToken) {
                    pushedCount++;
                }
            }
            catch (pushErr) {
                console.error(`[Admin Notification] Failed to send to ${u._id}:`, pushErr);
            }
        });
        await Promise.allSettled(sendPromises);
        res.json({
            success: true,
            message: `Notification delivered to ${targetUsers.length} user(s) (FCM push sent to ${pushedCount} active devices).`,
            totalRecipients: targetUsers.length,
            pushedCount,
        });
    }
    catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};
exports.sendNotification = sendNotification;
// GET /api/v1/admin/notifications/history
const getNotificationHistory = async (req, res) => {
    try {
        const history = await Notification_1.Notification.find()
            .populate('userId', 'fullName phone email role')
            .sort({ createdAt: -1 })
            .limit(50);
        res.json({ success: true, count: history.length, history });
    }
    catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};
exports.getNotificationHistory = getNotificationHistory;
//# sourceMappingURL=admin.controller.js.map